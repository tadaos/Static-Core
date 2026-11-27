import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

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

  public static string Run(string source, string target, int limit) {
    var parents = new List<SafeFileHandle>();
    try {
      PinParents(source, parents);
      if (!String.IsNullOrEmpty(target)) PinParents(target, parents);
      using (var handle = Open(source, false, String.IsNullOrEmpty(target))) {
        var original = Inspect(handle, false);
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
}
'@
  [Console]::WriteLine('ready')
} catch { exit 1 }
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $request = ConvertFrom-Json -InputObject $line
    [Console]::WriteLine([LocalFileCapture]::Run($request.source, $request.target, $request.limit))
  } catch { [Console]::WriteLine('error') }
}
`

export type CopyResult = 'ok' | 'missing' | 'denied' | 'busy' | 'too_large' | 'error' | 'unavailable'
const results = new Set<string>(['ok', 'missing', 'denied', 'busy', 'too_large', 'error'])

export interface FileCopyHelper {
  run(source: string, target: string | null, limit: number, signal: AbortSignal): Promise<CopyResult>
  close(): void
}

export class WindowsFileCopy implements FileCopyHelper {
  private child?: ChildProcessWithoutNullStreams
  private ready = false
  private unavailable = false
  private closed = false
  private pending?: (line: string) => void
  private queue: Promise<unknown> = Promise.resolve()

  run(source: string, target: string | null, limit: number, signal: AbortSignal): Promise<CopyResult> {
    const run = this.queue.then(() => this.runOne(source, target, limit, signal))
    this.queue = run.catch(() => {})
    return run
  }

  private async runOne(source: string, target: string | null, limit: number, signal: AbortSignal): Promise<CopyResult> {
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
    const answer = await this.receive(signal, 5000, () => child.stdin.write(JSON.stringify({ source, target, limit }) + '\n'))
    signal.throwIfAborted()
    return results.has(answer) ? answer as CopyResult : 'error'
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
