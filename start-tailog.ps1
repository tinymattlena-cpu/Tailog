param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'SilentlyContinue'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $dir

function Test-LocalPort3000 {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', 3000, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(250, $false)
    if ($ok -and $client.Connected) {
      $client.EndConnect($iar)
      $client.Close()
      return $true
    }
    $client.Close()
  } catch {}
  return $false
}

# First-time setup check: if dependencies or frontend build are missing, open visible setup script
if (-not (Test-Path (Join-Path $dir 'node_modules')) -or -not (Test-Path (Join-Path $dir 'dist\index.html'))) {
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$dir\start-windows.bat`"" -WorkingDirectory $dir
  exit 0
}

if (-not (Test-LocalPort3000)) {
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeExe -and (Test-Path 'C:\Program Files\nodejs\node.exe')) {
    $nodeExe = 'C:\Program Files\nodejs\node.exe'
  }
  if (-not $nodeExe -and (Test-Path "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
    $nodeExe = "$env:LOCALAPPDATA\Programs\nodejs\node.exe"
  }
  if (-not $nodeExe) {
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$dir\start-windows.bat`"" -WorkingDirectory $dir
    exit 1
  }

  $env:NODE_ENV = 'production'
  $logOut = Join-Path $dir 'tailog-server.log'
  $logErr = Join-Path $dir 'tailog-server.err.log'
  Start-Process -FilePath $nodeExe `
    -ArgumentList '--import', 'tsx', 'server.ts' `
    -WorkingDirectory $dir `
    -RedirectStandardOutput $logOut `
    -RedirectStandardError $logErr `
    -WindowStyle Hidden

  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-LocalPort3000) { break }
  }
}

if (-not $NoBrowser) {
  Start-Process 'http://localhost:3000'
}
