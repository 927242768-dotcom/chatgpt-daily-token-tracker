$ErrorActionPreference = 'Stop'

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Administrator)) {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
        '-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"')
    )
    exit
}

trap {
    Write-Host ''
    Write-Host ('Repair failed: ' + $_.Exception.Message) -ForegroundColor Red
    [void](Read-Host 'Press Enter to close')
    exit 1
}

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$RuntimeFile = Join-Path $Root 'config\runtime.json'
$NgrokConfig = Join-Path $Root 'config\ngrok.yml'
$BinDir = Join-Path $Root 'bin'
$StagedNgrok = Join-Path $BinDir 'ngrok.exe'
$TaskName = 'ChatGPT-Token-Tracker-Fixed'

if (-not (Test-Path $RuntimeFile)) { throw 'runtime.json is missing.' }
if (-not (Test-Path $NgrokConfig)) { throw 'ngrok.yml is missing.' }

$runtime = Get-Content $RuntimeFile -Raw | ConvertFrom-Json
$sourceNgrok = $null

try {
    $packages = @(Get-AppxPackage -AllUsers -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
    if (-not $packages -or $packages.Count -eq 0) {
        $packages = @(Get-AppxPackage -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
    }
    $package = $packages | Sort-Object Version -Descending | Select-Object -First 1
    if ($package -and $package.InstallLocation) {
        $candidate = Join-Path $package.InstallLocation 'ngrok.exe'
        if (Test-Path $candidate) { $sourceNgrok = $candidate }
    }
} catch {}

if (-not $sourceNgrok) {
    $candidate = [string]$runtime.ngrokPath
    if ($candidate -and (Test-Path $candidate)) { $sourceNgrok = $candidate }
}

if (-not $sourceNgrok) { throw 'Could not find a usable ngrok.exe source.' }

Write-Host ('Source ngrok: ' + $sourceNgrok) -ForegroundColor Cyan
New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

# 先停止计划任务和旧进程，再覆盖项目内的 ngrok.exe。
# Windows 不允许覆盖正在运行的 EXE；旧版本正是在这里导致修复脚本失败。
Write-Host 'Stopping old startup task and project processes...' -ForegroundColor Yellow
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

# 停止本项目的 ngrok 进程。优先按可执行文件路径识别，路径不可读时再按命令行识别。
try {
    Get-CimInstance Win32_Process -Filter "Name='ngrok.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
        $exePath = [string]$_.ExecutablePath
        $cmdLine = [string]$_.CommandLine
        $isProjectNgrok = $false
        if ($exePath) {
            try { $isProjectNgrok = ([IO.Path]::GetFullPath($exePath) -eq [IO.Path]::GetFullPath($StagedNgrok)) } catch {}
        }
        if (-not $isProjectNgrok -and $cmdLine) {
            $isProjectNgrok = $cmdLine -like ('*' + $Root + '\bin\ngrok.exe*') -or $cmdLine -like ('*' + $NgrokConfig + '*')
        }
        if ($isProjectNgrok -and $_.ProcessId) {
            Write-Host ('Stopping old ngrok process PID ' + $_.ProcessId)
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
} catch {}

# 停止旧的 8787 MCP 监听进程，让新版 Host 白名单真正加载。
try {
    $listeners = @(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue)
    foreach ($listener in $listeners) {
        if ($listener.OwningProcess -and $listener.OwningProcess -ne $PID) {
            Write-Host ('Stopping old MCP process PID ' + $listener.OwningProcess)
            Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
        }
    }
} catch {}

Start-Sleep -Seconds 2

# 文件释放后再覆盖复制；如果杀进程后系统仍短暂持锁，自动重试。
$copied = $false
for ($copyTry = 1; $copyTry -le 10; $copyTry++) {
    try {
        Copy-Item -LiteralPath $sourceNgrok -Destination $StagedNgrok -Force -ErrorAction Stop
        $copied = $true
        break
    } catch {
        if ($copyTry -eq 10) { throw }
        Write-Host ('Waiting for ngrok.exe file lock to release... ' + $copyTry + '/10') -ForegroundColor Yellow
        Start-Sleep -Seconds 1
    }
}
if (-not $copied) { throw 'Could not copy project-local ngrok.exe.' }

$item = Get-Item $StagedNgrok
if ($item.Length -le 0) { throw 'The copied ngrok.exe is empty.' }

Write-Host ('Project-local ngrok: ' + $StagedNgrok) -ForegroundColor Green
& $StagedNgrok version
if ($LASTEXITCODE -ne 0) { throw 'The copied ngrok.exe could not run.' }

$runtime.ngrokPath = $StagedNgrok
$runtime | ConvertTo-Json | Set-Content -Path $RuntimeFile -Encoding UTF8

Write-Host 'Starting repaired startup task...' -ForegroundColor Yellow
Start-ScheduledTask -TaskName $TaskName

$localHealth = 'http://127.0.0.1:8787/health'
$publicHealth = ([string]$runtime.publicOrigin).TrimEnd('/') + '/health'
$localOk = $false
$publicOk = $false

for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 1
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $localHealth -TimeoutSec 3
        if ($r.StatusCode -eq 200) { $localOk = $true }
    } catch {}
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $publicHealth -TimeoutSec 5
        if ($r.StatusCode -eq 200) { $publicOk = $true }
    } catch {}
    if ($localOk -and $publicOk) { break }
}

Write-Host ''
Write-Host ('Local MCP health:  ' + $(if ($localOk) { 'OK' } else { 'FAILED' })) -ForegroundColor $(if ($localOk) { 'Green' } else { 'Red' })
Write-Host ('Public MCP health: ' + $(if ($publicOk) { 'OK' } else { 'FAILED' })) -ForegroundColor $(if ($publicOk) { 'Green' } else { 'Red' })
Write-Host ('Fixed MCP URL: ' + [string]$runtime.mcpUrl) -ForegroundColor Cyan

if (-not $publicOk) {
    Write-Host ('Log: ' + (Join-Path $Root 'data\fixed-supervisor.log')) -ForegroundColor Yellow
    [void](Read-Host 'Press Enter to close')
    exit 2
}

Write-Host ''
Write-Host 'Repair completed successfully.' -ForegroundColor Green
[void](Read-Host 'Press Enter to close')
