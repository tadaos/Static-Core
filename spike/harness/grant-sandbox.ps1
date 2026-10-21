# Run as the owner (outside the sandbox) after harness.cjs is listening.
# Adds an ACE for the local CodexSandboxOffline account only (no Everyone, no FullControl).
$ErrorActionPreference = 'Stop'
$info = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'connection.json') -Raw | ConvertFrom-Json
$leaf = $info.pipe.Substring('\\.\pipe\'.Length)
$rights = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::ReadPermissions -bor [System.IO.Pipes.PipeAccessRights]::ChangePermissions
$c = [System.IO.Pipes.NamedPipeClientStream]::new('.', $leaf, $rights, [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::Identification, [System.IO.HandleInheritability]::None)
try {
  $c.Connect(2000)
  $sec = $c.GetAccessControl()
  $sid = [System.Security.Principal.NTAccount]::new($env:COMPUTERNAME, 'CodexSandboxOffline').Translate([System.Security.Principal.SecurityIdentifier])
  $allow = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::CreateNewInstance
  $sec.AddAccessRule([System.IO.Pipes.PipeAccessRule]::new($sid, $allow, [System.Security.AccessControl.AccessControlType]::Allow))
  $c.SetAccessControl($sec)
  'AFTER: ' + $c.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
} finally { $c.Dispose() }
