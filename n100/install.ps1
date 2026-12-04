# Installs the Boom Boom sync agent on this Windows PC (run in PowerShell as Administrator).
# Usage: .\install.ps1 -Server https://ludo-online-g750.onrender.com -Token <SYNC_TOKEN>
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$Dir = "C:\BoomSync"
)
$ErrorActionPreference = 'Stop'

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "Node.js is not installed. Install it first: winget install OpenJS.NodeJS.LTS" }

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'boom-sync.js') $Dir
$json = @{ server = $Server.TrimEnd('/'); token = $Token } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Dir 'config.json'), $json, (New-Object Text.UTF8Encoding $false))  # no BOM

# Run at startup as SYSTEM, restart if it ever stops
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$Dir\boom-sync.js`"" -WorkingDirectory $Dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'BoomBoomSync' -Action $action -Trigger $trigger -Settings $settings `
  -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName 'BoomBoomSync'
Write-Host "Installed. Data and log: $Dir\data"
