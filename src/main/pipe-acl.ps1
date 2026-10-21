param([Parameter(Mandatory=$true)][string]$PipePath)
$ErrorActionPreference = 'Stop'
if ($PipePath -notmatch '^\\\\\.\\pipe\\stcore-[\w-]+$') { throw 'Invalid staticCore pipe' }
$leaf = $PipePath.Substring('\\.\pipe\'.Length)
$rights = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::ReadPermissions -bor [System.IO.Pipes.PipeAccessRights]::ChangePermissions
$client = [System.IO.Pipes.NamedPipeClientStream]::new('.', $leaf, $rights, [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::Identification, [System.IO.HandleInheritability]::None)
try {
  $client.Connect(2000)
  $security = $client.GetAccessControl()
  $sid = ([System.Security.Principal.NTAccount]::new($env:COMPUTERNAME, 'CodexSandboxOffline')).Translate([System.Security.Principal.SecurityIdentifier])
  $allow = [System.IO.Pipes.PipeAccessRights]::ReadData -bor [System.IO.Pipes.PipeAccessRights]::WriteData
  # Replace this SID's explicit allow ACE, including any wider ACE from an older launch.
  $security.SetAccessRule([System.IO.Pipes.PipeAccessRule]::new($sid, $allow, [System.Security.AccessControl.AccessControlType]::Allow))
  $client.SetAccessControl($security)
  [pscustomobject]@{ SandboxSid=$sid.Value; Dacl=$client.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access) } | ConvertTo-Json -Compress
} finally { $client.Dispose() }
