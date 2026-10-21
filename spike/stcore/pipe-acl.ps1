param([Parameter(Mandatory=$true)][string]$PipePath)
$ErrorActionPreference = 'Stop'
if (-not $PipePath.StartsWith('\\.\pipe\stcore-t7-')) { throw 'Only stcore T7 test pipes allowed' }
$leaf = $PipePath.Substring('\\.\pipe\'.Length)
$rights = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::ReadPermissions -bor [System.IO.Pipes.PipeAccessRights]::ChangePermissions
$pipeClient = [System.IO.Pipes.NamedPipeClientStream]::new('.', $leaf, $rights, [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::Identification, [System.IO.HandleInheritability]::None)
try {
  $pipeClient.Connect(2000)
  $security = $pipeClient.GetAccessControl()
  $sid = ([System.Security.Principal.NTAccount]::new($env:COMPUTERNAME, 'CodexSandboxOffline')).Translate([System.Security.Principal.SecurityIdentifier])
  $allow = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::CreateNewInstance
  $security.AddAccessRule([System.IO.Pipes.PipeAccessRule]::new($sid, $allow, [System.Security.AccessControl.AccessControlType]::Allow))
  $pipeClient.SetAccessControl($security)
  [pscustomobject]@{ SandboxSid=$sid.Value; Dacl=$pipeClient.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access) } | ConvertTo-Json -Compress
} finally { $pipeClient.Dispose() }
