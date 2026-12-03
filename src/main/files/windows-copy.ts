import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FILE_MAX_BYTES } from '../../../packages/protocol/file'

// Pin each directory against rename, and open the final component without following a reparse point.
// The source handle denies write and delete sharing until the bounded copy and identity check finish.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class LocalFileCapture {
  [StructLayout(LayoutKind.Sequential)]
  private struct Info {
    public uint Attributes, CreatedLow, CreatedHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
    uint creation, uint flags, IntPtr template);

  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern bool MoveFileEx(string existing, string target, uint flags);

  private static Info Inspect(SafeFileHandle handle, bool directory) {
    Info info;
    if (!GetFileInformationByHandle(handle, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
    if ((info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory)
      throw new Win32Exception(5);
    return info;
  }

  private static SafeFileHandle Open(string path, bool directory, bool metadata = false) {
    var handle = CreateFile(path, directory ? 1u : metadata ? 0x80u : 0x80000000u, directory ? 3u : metadata ? 7u : 1u, IntPtr.Zero,
      3, 0x00200000u | (directory ? 0x02000000u : 0u), IntPtr.Zero);
    if (handle.IsInvalid) {
      int code = Marshal.GetLastWin32Error();
      handle.Dispose();
      throw new Win32Exception(code);
    }
    return handle;
  }

  private static void PinParents(string path, List<SafeFileHandle> parents) {
    var root = Path.GetPathRoot(path);
    var drive = new DriveInfo(root).DriveType;
    if (drive != DriveType.Fixed && drive != DriveType.Removable && drive != DriveType.Ram)
      throw new Win32Exception(5);
    var parts = path.Substring(root.Length).Split('\\');
    var current = root;
    for (int i = 0; i < parts.Length - 1; i++) {
      current = Path.Combine(current, parts[i]);
      var parent = Open(current, true);
      parents.Add(parent);
      Inspect(parent, true);
    }
  }

  public static string Run(string source, string target, int limit, bool singleLink) {
    var parents = new List<SafeFileHandle>();
    try {
      PinParents(source, parents);
      if (!String.IsNullOrEmpty(target)) PinParents(target, parents);
      using (var handle = Open(source, false, String.IsNullOrEmpty(target))) {
        var original = Inspect(handle, false);
        if (singleLink && original.Links != 1) return "denied";
        if (target == null || target.Length == 0) return "ok";
        if (original.SizeHigh != 0 || original.SizeLow > limit) return "too_large";
        using (var input = new FileStream(handle, FileAccess.Read))
        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
          var buffer = new byte[65536];
          int read, total = 0;
          while ((read = input.Read(buffer, 0, buffer.Length)) != 0) {
            total += read;
            if (total > limit) return "too_large";
            output.Write(buffer, 0, read);
          }
          if (total != original.SizeLow) return "busy";
          using (var check = Open(source, false)) {
            var now = Inspect(check, false);
            if (original.Volume != now.Volume || original.IndexHigh != now.IndexHigh ||
                original.IndexLow != now.IndexLow || original.SizeLow != now.SizeLow ||
                original.WriteHigh != now.WriteHigh || original.WriteLow != now.WriteLow)
              return "busy";
          }
        }
      }
      return "ok";
    } catch (Win32Exception e) {
      switch (e.NativeErrorCode) {
        case 2: case 3: return "missing";
        case 5: return "denied";
        case 32: case 33: return "busy";
        default: return "error";
      }
    } catch (Exception) { return "error"; }
    finally { for (int i = parents.Count - 1; i >= 0; i--) parents[i].Dispose(); }
  }

  public static string Publish(string source, string temporary, string target, bool hasZone, string zone, int limit) {
    var parents = new List<SafeFileHandle>();
    bool created = false;
    try {
      PinParents(source, parents);
      PinParents(target, parents);
      if (Path.GetDirectoryName(temporary) != Path.GetDirectoryName(target)) return "denied";
      using (var handle = Open(source, false)) {
        var original = Inspect(handle, false);
        if (original.SizeHigh != 0 || original.SizeLow > limit) return "too_large";
        using (var input = new FileStream(handle, FileAccess.Read))
        using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {
          created = true;
          input.CopyTo(output);
          output.Flush(true);
          if (hasZone) {
            using (var zoneHandle = CreateFile(temporary + ":Zone.Identifier", 0x40000000u, 0, IntPtr.Zero, 1, 0, IntPtr.Zero)) {
              if (zoneHandle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
              using (var mark = new FileStream(zoneHandle, FileAccess.Write)) {
                var bytes = Convert.FromBase64String(zone);
                mark.Write(bytes, 0, bytes.Length);
                mark.Flush(true);
              }
            }
          }
        }
        // No replacement flag. The complete file and its streams appear together.
        if (!MoveFileEx(temporary, target, 8u)) throw new Win32Exception(Marshal.GetLastWin32Error());
        created = false;
      }
      return "ok";
    } catch (Win32Exception e) {
      return e.NativeErrorCode == 80 || e.NativeErrorCode == 183 ? "exists"
        : e.NativeErrorCode == 5 ? "denied" : "error";
    } catch (Exception) { return "error"; }
    finally {
      if (created) try { File.Delete(temporary); } catch { }
      for (int i = parents.Count - 1; i >= 0; i--) parents[i].Dispose();
    }
  }
}
'@
  [Console]::WriteLine('ready')
} catch { exit 1 }
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $request = ConvertFrom-Json -InputObject $line
    if ($request.temporary) {
      [Console]::WriteLine([LocalFileCapture]::Publish($request.source, $request.temporary, $request.target,
        [bool]$request.hasZone, [string]$request.zone, $request.limit))
    } else {
      [Console]::WriteLine([LocalFileCapture]::Run($request.source, $request.target, $request.limit, [bool]$request.singleLink))
    }
  } catch { [Console]::WriteLine('error') }
}
`

export type CopyResult = 'ok' | 'missing' | 'denied' | 'busy' | 'too_large' | 'error' | 'unavailable'
const results = new Set<string>(['ok', 'missing', 'denied', 'busy', 'too_large', 'error'])

export interface FileCopyHelper {
  run(source: string, target: string | null, limit: number, signal: AbortSignal, singleLink?: boolean): Promise<CopyResult>
  close(): void
}
type Request = { source: string; target: string | null; limit: number; singleLink?: boolean;
  temporary?: string; hasZone?: boolean; zone?: string | null }

export class WindowsFileCopy implements FileCopyHelper {
  private child?: ChildProcessWithoutNullStreams
  private ready = false
  private unavailable = false
  private closed = false
  private pending?: (line: string) => void
  private queue: Promise<unknown> = Promise.resolve()

  run(source: string, target: string | null, limit: number, signal: AbortSignal, singleLink = false): Promise<CopyResult> {
    return this.request({ source, target, limit, singleLink }, signal).then(answer =>
      answer === 'unavailable' || results.has(answer) ? answer as CopyResult : 'error')
  }

  publish(source: string, temporary: string, target: string, zone: string | null, bytes: number, signal: AbortSignal, current: () => void): Promise<string> {
    // Allow 5 seconds of fixed overhead and 1 MiB/s for a slow destination.
    const timeout = 5000 + Math.ceil(bytes / (1024 * 1024)) * 1000
    return this.request({ source, temporary, target, limit: FILE_MAX_BYTES, hasZone: zone !== null, zone }, signal, current, timeout)
  }

  private request(input: Request, signal: AbortSignal, current?: () => void, timeout = 5000): Promise<string> {
    const run = this.queue.then(() => this.runOne(input, signal, timeout, current))
    this.queue = run.catch(() => {})
    return run
  }

  private async runOne(input: Request, signal: AbortSignal, timeout: number, current?: () => void): Promise<string> {
    signal.throwIfAborted()
    if (this.closed) throw new Error('file_not_found')
    if (process.platform !== 'win32' || this.unavailable) return 'unavailable'
    if (!this.child) {
      const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true })
      this.child = child
      child.stderr.resume()
      const lines = createInterface({ input: child.stdout })
      lines.on('line', line => { if (this.child === child) this.pending?.(line.trim()) })
      const done = () => { if (this.child === child) { this.child = undefined; this.ready = false; this.pending?.('') } }
      child.on('error', done)
      child.on('exit', done)
      child.stdin.on('error', () => { if (this.child === child) this.stop() })
      const reply = await this.receive(signal, 10000)
      if (reply !== 'ready') {
        this.stop()
        signal.throwIfAborted()
        if (!this.closed) this.unavailable = true
        return 'unavailable'
      }
      this.ready = true
    }
    const child = this.child
    if (!child || !this.ready) return 'error'
    current?.()
    const answer = await this.receive(signal, timeout, () => child.stdin.write(JSON.stringify(input) + '\n'))
    signal.throwIfAborted()
    return answer
  }

  private receive(signal: AbortSignal, timeout: number, send?: () => void): Promise<string> {
    return new Promise(resolve => {
      const finish = (line: string) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.pending = undefined
        resolve(line)
      }
      const cancel = () => this.stop()
      const timer = setTimeout(cancel, timeout)
      this.pending = finish
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      else send?.()
    })
  }

  private stop(): void {
    const child = this.child
    if (!child) { this.pending?.(''); return }
    // Keep the pending job claimed until the process exits and releases its file handles.
    child.kill()
  }

  close(): void {
    this.closed = true
    this.stop()
  }
}
