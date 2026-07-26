$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$stdoutPath = Join-Path $env:TEMP "rumble-sync-launch.stdout.log"
$stderrPath = Join-Path $env:TEMP "rumble-sync-launch.stderr.log"

function Show-Message([string]$message) {
  $shell = New-Object -ComObject WScript.Shell
  [void]$shell.Popup($message, 0, "Rumble Sync", 0x30)
}

function Show-RumbleWindow {
  $window = Get-Process electron -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -eq "Rumble Sync" } |
    Select-Object -First 1
  if (-not $window) { return $false }

  $shell = New-Object -ComObject WScript.Shell
  [void]$shell.AppActivate($window.Id)
  return $true
}

trap {
  Show-Message "Startup failed: $($_.Exception.Message)`n`nLog: $stdoutPath"
  exit 1
}

if (Show-RumbleWindow) { exit 0 }

$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
  Show-Message "Node.js / npm was not found. Install Node.js and try again."
  exit 1
}

$nodeModules = Join-Path $projectRoot "node_modules"
if (-not (Test-Path -LiteralPath $nodeModules)) {
  Push-Location $projectRoot
  & $npmCommand.Source install
  $installExitCode = $LASTEXITCODE
  Pop-Location
  if ($installExitCode -ne 0) {
    Show-Message "Dependency installation failed with exit code $installExitCode."
    exit 1
  }
}

$listener = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1

if ($listener) {
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue
  if ($owner.CommandLine -notlike "*$projectRoot*") {
    Show-Message "Port 5173 is used by another program (PID $($listener.OwningProcess))."
    exit 1
  }

  $electronCommand = Join-Path $projectRoot "node_modules\.bin\electron.cmd"
  if (-not (Test-Path -LiteralPath $electronCommand)) {
    Show-Message "Electron is missing from node_modules. Run npm install and try again."
    exit 1
  }
  $electronArgs = @{
    FilePath = $electronCommand
    ArgumentList = @(".")
    WorkingDirectory = $projectRoot
    WindowStyle = "Hidden"
  }
  Start-Process @electronArgs | Out-Null
} else {
  Clear-Content -LiteralPath $stdoutPath -ErrorAction SilentlyContinue
  Clear-Content -LiteralPath $stderrPath -ErrorAction SilentlyContinue
  $desktopArgs = @{
    FilePath = $npmCommand.Source
    ArgumentList = @("run", "desktop:dev")
    WorkingDirectory = $projectRoot
    WindowStyle = "Hidden"
    RedirectStandardOutput = $stdoutPath
    RedirectStandardError = $stderrPath
  }
  Start-Process @desktopArgs | Out-Null
}

$deadline = (Get-Date).AddSeconds(30)
do {
  Start-Sleep -Milliseconds 400
  if (Show-RumbleWindow) { exit 0 }
} while ((Get-Date) -lt $deadline)

$errorTail = (Get-Content -LiteralPath $stderrPath -Tail 12 -ErrorAction SilentlyContinue) -join "`n"
$detail = ""
if ($errorTail) { $detail = "`n`n$errorTail" }
Show-Message "Rumble Sync did not open within 30 seconds.`nLog: $stdoutPath$detail"
exit 1
