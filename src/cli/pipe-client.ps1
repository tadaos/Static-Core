param([Parameter(Mandatory=$true)][string]$PipePath, [int]$TimeoutMs=3000, [int]$ResponseLimit=262144)
$ErrorActionPreference = 'Stop'
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
if ($PipePath -notmatch '^\\\\\.\\pipe\\stcore-[\w-]+$') { throw 'Invalid pipe' }
# ReadData|WriteData deliberately excludes CreateNewInstance (FILE_APPEND_DATA for a generic Node pipe client).
$rights = [System.IO.Pipes.PipeAccessRights]::ReadData -bor [System.IO.Pipes.PipeAccessRights]::WriteData
$client = [System.IO.Pipes.NamedPipeClientStream]::new('.', $PipePath.Substring('\\.\pipe\'.Length), $rights, [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::Identification, [System.IO.HandleInheritability]::None)
try {
  try {
    # Reserve time for the helper to report a definitive pre-write failure before the parent deadline.
    # .NET Framework Connect(timeout) busy-spins for TimeoutMs/2 when the pipe is absent.
    $client.Connect([Math]::Max(1,[int]($TimeoutMs / 2)))
  } catch {
    # Exit 2 is a private transport contract: no request bytes have been written.
    [Console]::Error.WriteLine('stcore pipe connect failed before write')
    exit 2
  }
  # Parent only supplies the frame after this handshake: its deadline before this point is pre-write too.
  [Console]::Out.WriteLine('stcore-connected')
  [Console]::Out.Flush()
  $frame = [Console]::In.ReadLine()
  if ($null -eq $frame -or $utf8.GetByteCount($frame) -gt 262143) { throw 'Frame too large' }
  $bytes = $utf8.GetBytes($frame + "`n")
  $client.Write($bytes,0,$bytes.Length)
  $client.Flush()
  $response = [System.IO.MemoryStream]::new()
  try {
    $chunk = [byte[]]::new(4096)
    while ($true) {
      $count = $client.Read($chunk,0,$chunk.Length)
      if ($count -eq 0) { throw 'Closed before response' }
      $newline = [Array]::IndexOf($chunk,[byte]10,0,$count)
      $take = if ($newline -ge 0) { $newline } else { $count }
      # The limit counts the line break, which is not kept here.
      if ($response.Length + $take -ge $ResponseLimit) { throw 'Response too large' }
      $response.Write($chunk,0,$take)
      if ($newline -ge 0) { break }
    }
    [Console]::Out.Write($utf8.GetString($response.ToArray()) + "`n")
  } finally { $response.Dispose() }
} catch {
  # Never print the frame, token, payload or a PowerShell exception containing command text.
  [Console]::Error.WriteLine('stcore pipe transport failed')
  exit 1
} finally { $client.Dispose() }
