$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$RuntimeFile = Join-Path $Root 'config\runtime.json'
$NgrokConfig = Join-Path $Root 'config\ngrok.yml'
$LogDir = Join-Path $Root 'data'
$LogFile = Join-Path $LogDir 'fixed-supervisor.log'
$HealthUrl = 'http://127.0.0.1:8787/health'

if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}

function Write-TrackerLog([string]$Message) {
    try {
        $line = ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message)
        Add-Content -Path $LogFile -Value $line -Encoding UTF8
        $info = Get-Item $LogFile -ErrorAction SilentlyContinue
        if ($info -and $info.Length -gt 2MB) {
            $tail = Get-Content $LogFile -Tail 1000
            Set-Content -Path $LogFile -Value $tail -Encoding UTF8
        }
    } catch {}
}

function Test-LocalServer {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $HealthUrl -TimeoutSec 3
        return $r.StatusCode -eq 200
    } catch {
        return $false
    }
}

if (-not (Test-Path $RuntimeFile)) {
    Write-TrackerLog 'runtime.json is missing; supervisor stopped.'
    exit 2
}
if (-not (Test-Path $NgrokConfig)) {
    Write-TrackerLog 'ngrok.yml is missing; supervisor stopped.'
    exit 3
}

$runtime = Get-Content $RuntimeFile -Raw | ConvertFrom-Json
$nodePath = [string]$runtime.nodePath
$ngrokPath = [string]$runtime.ngrokPath

function Resolve-NgrokExecutable([string]$ConfiguredPath) {
    # Prefer the configured project-local executable. The setup stages ngrok to
    # D:\插件\bin\ngrok.exe specifically so a SYSTEM startup task can access it.
    if ($ConfiguredPath -and (Test-Path $ConfiguredPath)) {
        try {
            $item = Get-Item $ConfiguredPath -ErrorAction Stop
            if ($item.Length -gt 0 -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                return $ConfiguredPath
            }
        } catch {}
    }

    # Fallback for older runtime.json files: resolve the Store package's real
    # executable. This path may still be unusable by SYSTEM, so setup/repair
    # should copy it to the project-local bin directory before normal use.
    try {
        $packages = @(Get-AppxPackage -AllUsers -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
        if (-not $packages -or $packages.Count -eq 0) {
            $packages = @(Get-AppxPackage -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
        }
        $package = $packages | Sort-Object Version -Descending | Select-Object -First 1
        if ($package -and $package.InstallLocation) {
            $candidate = Join-Path $package.InstallLocation 'ngrok.exe'
            if (Test-Path $candidate) { return $candidate }
        }
    } catch {}
    return $null
}

$ngrokPath = Resolve-NgrokExecutable $ngrokPath

if (-not (Test-Path $nodePath)) {
    Write-TrackerLog ('node.exe not found: ' + $nodePath)
    exit 4
}
if (-not $ngrokPath -or -not (Test-Path $ngrokPath)) {
    Write-TrackerLog 'A runnable ngrok.exe could not be resolved.'
    exit 5
}
Write-TrackerLog ('Using ngrok: ' + $ngrokPath)

$nodeProcess = $null
$ngrokProcess = $null
$failedHealthChecks = 0
Write-TrackerLog 'Fixed supervisor started.'

while ($true) {
    try {
        $nodeAlive = $nodeProcess -and -not $nodeProcess.HasExited
        if (-not (Test-LocalServer)) {
            $failedHealthChecks++
            if (-not $nodeAlive -or $failedHealthChecks -ge 3) {
                if ($nodeAlive) {
                    try { Stop-Process -Id $nodeProcess.Id -Force -ErrorAction SilentlyContinue } catch {}
                }
                Write-TrackerLog 'Starting local MCP server.'
                $nodeProcess = Start-Process -FilePath $nodePath -ArgumentList 'src/server.js' -WorkingDirectory $Root -WindowStyle Hidden -PassThru
                $failedHealthChecks = 0
                Start-Sleep -Seconds 2
            }
        } else {
            $failedHealthChecks = 0
        }

        $ngrokAlive = $ngrokProcess -and -not $ngrokProcess.HasExited
        if (-not $ngrokAlive) {
            Write-TrackerLog 'Starting fixed ngrok endpoint.'
            $ngrokProcess = Start-Process -FilePath $ngrokPath -ArgumentList @('start','--all','--config',$NgrokConfig) -WorkingDirectory $Root -WindowStyle Hidden -PassThru
        }
    } catch {
        Write-TrackerLog ('Supervisor error: ' + $_.Exception.Message)
    }

    Start-Sleep -Seconds 10
}
