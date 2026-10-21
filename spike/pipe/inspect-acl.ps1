# Run outside the Codex sandbox, as the server owner. No mutation by default.
param([switch]$GrantSandboxIdentity)
$ErrorActionPreference = 'Stop'
$info = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'connection.json') -Raw | ConvertFrom-Json
$pipeLeaf = $info.pipe.Substring('\\.\pipe\'.Length)
$rights = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::ReadPermissions -bor [System.IO.Pipes.PipeAccessRights]::ChangePermissions
$client = [System.IO.Pipes.NamedPipeClientStream]::new('.', $pipeLeaf, $rights, [System.IO.Pipes.PipeOptions]::None, [System.Security.Principal.TokenImpersonationLevel]::Identification, [System.IO.HandleInheritability]::None)
try {
  $client.Connect(2000)
  $security = $client.GetAccessControl()
  'BEFORE: ' + $security.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
  if ($GrantSandboxIdentity) {
    $account = [System.Security.Principal.NTAccount]::new($env:COMPUTERNAME, 'CodexSandboxOffline')
    $sid = $account.Translate([System.Security.Principal.SecurityIdentifier])
    # Node opens GENERIC_READ|GENERIC_WRITE; generic write includes the bit also
    # called CreateNewInstance for pipes. Scope this grant to the sandbox account.
    $allow = [System.IO.Pipes.PipeAccessRights]::ReadWrite -bor [System.IO.Pipes.PipeAccessRights]::CreateNewInstance
    $rule = [System.IO.Pipes.PipeAccessRule]::new($sid, $allow, [System.Security.AccessControl.AccessControlType]::Allow)
    $security.AddAccessRule($rule)
    $client.SetAccessControl($security)
    'AFTER: ' + $client.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
    'Granted sandbox SID only: ' + $sid.Value
  }
} finally { $client.Dispose() }
