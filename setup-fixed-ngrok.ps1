$ErrorActionPreference = 'Stop'

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Administrator)) {
    $args = @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"'))
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $args
    exit
}

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$ConfigDir = Join-Path $Root 'config'
$DataDir = Join-Path $Root 'data'
$NgrokConfig = Join-Path $ConfigDir 'ngrok.yml'
$BootstrapConfig = Join-Path $ConfigDir 'ngrok-bootstrap.yml'
$RuntimeFile = Join-Path $ConfigDir 'runtime.json'
$FixedUrlFile = Join-Path $DataDir 'fixed-public-mcp-url.txt'
$TaskName = 'ChatGPT-Token-Tracker-Fixed'
$HealthUrl = 'http://127.0.0.1:8787/health'

New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

function Pause-Exit([string]$Message, [int]$Code = 1) {
    Write-Host ''
    Write-Host $Message -ForegroundColor Red
    Write-Host 'Press Enter to close.'
    [void](Read-Host)
    exit $Code
}

function Find-Executable([string]$Name, [string[]]$Fallbacks) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    foreach ($candidate in $Fallbacks) {
        if ($candidate -and (Test-Path $candidate)) { return $candidate }
    }
    return $null
}

function Resolve-NgrokExecutable([string]$CandidatePath) {
    # The Microsoft Store package exposes a 0-byte execution alias under the
    # user's WindowsApps directory. A SYSTEM startup task cannot execute that
    # alias, so resolve the actual ngrok.exe inside the MSIX package instead.
    try {
        $packages = @(Get-AppxPackage -AllUsers -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
        if (-not $packages -or $packages.Count -eq 0) {
            $packages = @(Get-AppxPackage -Name 'ngrok.ngrok' -ErrorAction SilentlyContinue)
        }
        $package = $packages | Sort-Object Version -Descending | Select-Object -First 1
        if ($package -and $package.InstallLocation) {
            $realExe = Join-Path $package.InstallLocation 'ngrok.exe'
            if (Test-Path $realExe) { return $realExe }
        }
    } catch {}

    if ($CandidatePath -and (Test-Path $CandidatePath)) {
        try {
            $item = Get-Item $CandidatePath -ErrorAction Stop
            if ($item.Length -gt 0 -or -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                return $CandidatePath
            }
        } catch {}
    }
    return $null
}

function Test-LocalServer {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $HealthUrl -TimeoutSec 3
        return $r.StatusCode -eq 200
    } catch { return $false }
}

function ConvertFrom-Secure([Security.SecureString]$SecureValue) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Quote-Yaml([string]$Value) {
    return "'" + $Value.Replace("'", "''") + "'"
}

Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ' ChatGPT Token Tracker - Fixed URL / Auto Start Setup' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host ''

$nodePath = Find-Executable 'node.exe' @('D:\Node.js\node.exe')
if (-not $nodePath) {
    Pause-Exit 'Node.js was not found. Install Node.js and run this setup again.'
}
Write-Host ('Node.js: ' + $nodePath) -ForegroundColor Green

if (-not (Test-LocalServer)) {
    Write-Host 'Starting the local MCP server...'
    Start-Process -FilePath $nodePath -ArgumentList 'src/server.js' -WorkingDirectory $Root -WindowStyle Hidden | Out-Null
    $ready = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-LocalServer) { $ready = $true; break }
    }
    if (-not $ready) { Pause-Exit 'The local MCP server did not start on 127.0.0.1:8787.' }
}
Write-Host 'Local MCP server: OK' -ForegroundColor Green

$ngrokFallbacks = @(
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\ngrok.exe'),
    (Join-Path $env:USERPROFILE 'scoop\shims\ngrok.exe'),
    'C:\Program Files\ngrok\ngrok.exe',
    'C:\Program Files (x86)\ngrok\ngrok.exe'
)
$ngrokPath = Find-Executable 'ngrok.exe' $ngrokFallbacks
$ngrokPath = Resolve-NgrokExecutable $ngrokPath

if (-not $ngrokPath) {
    Write-Host ''
    Write-Host 'ngrok is not installed. Installing it with WinGet...' -ForegroundColor Yellow
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $winget) {
        Start-Process 'https://ngrok.com/download/windows'
        Pause-Exit 'WinGet is unavailable. I opened the official ngrok download page. Install ngrok, then run this setup again.'
    }

    & $winget.Source install ngrok -s msstore --accept-source-agreements --accept-package-agreements
    Start-Sleep -Seconds 2
    $ngrokPath = Find-Executable 'ngrok.exe' $ngrokFallbacks
    $ngrokPath = Resolve-NgrokExecutable $ngrokPath
    if (-not $ngrokPath) {
        Pause-Exit 'ngrok installation finished, but ngrok.exe is not visible yet. Close this window and run the setup again.'
    }
}
Write-Host ('ngrok source: ' + $ngrokPath) -ForegroundColor Green

# Stage ngrok outside the protected Microsoft Store WindowsApps directory.
# SYSTEM scheduled tasks cannot reliably execute binaries from WindowsApps,
# even when the current user can. The project-local copy is stable and readable
# by the startup task.
$BinDir = Join-Path $Root 'bin'
$StagedNgrok = Join-Path $BinDir 'ngrok.exe'
New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
try {
    Copy-Item -LiteralPath $ngrokPath -Destination $StagedNgrok -Force
    if (-not (Test-Path $StagedNgrok) -or (Get-Item $StagedNgrok).Length -le 0) {
        throw 'The staged ngrok.exe is missing or empty.'
    }
    $ngrokPath = $StagedNgrok
    Write-Host ('ngrok staged for startup: ' + $ngrokPath) -ForegroundColor Green
} catch {
    Pause-Exit ('Could not copy ngrok.exe to the project bin directory: ' + $_.Exception.Message)
}

Write-Host ''
Write-Host 'A free ngrok account is required for the stable development domain.' -ForegroundColor Yellow
Write-Host 'Your authtoken stays on this PC. Do NOT send it in ChatGPT.' -ForegroundColor Yellow
Start-Process 'https://dashboard.ngrok.com/get-started/your-authtoken'
Write-Host 'The ngrok authtoken page has been opened in your browser.'
$secureToken = Read-Host 'Paste the ngrok authtoken here (input is hidden)' -AsSecureString
$token = ConvertFrom-Secure $secureToken
if ([string]::IsNullOrWhiteSpace($token)) { Pause-Exit 'No authtoken was entered.' }

$bootstrapYaml = @"
version: 3
agent:
  authtoken: $(Quote-Yaml $token)
"@
Set-Content -Path $BootstrapConfig -Value $bootstrapYaml -Encoding UTF8

Write-Host ''
Write-Host 'Discovering your account-assigned fixed ngrok domain...' -ForegroundColor Yellow
$bootstrapOut = Join-Path $DataDir 'ngrok-bootstrap.out.log'
$bootstrapErr = Join-Path $DataDir 'ngrok-bootstrap.err.log'
Remove-Item $bootstrapOut,$bootstrapErr -Force -ErrorAction SilentlyContinue

$bootstrap = Start-Process -FilePath $ngrokPath -ArgumentList @('http','8787','--config',$BootstrapConfig) -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $bootstrapOut -RedirectStandardError $bootstrapErr -PassThru
$publicUrl = $null
try {
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        try {
            $tunnels = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2
            $httpsTunnel = $tunnels.tunnels | Where-Object { $_.public_url -like 'https://*' } | Select-Object -First 1
            if ($httpsTunnel) {
                $publicUrl = [string]$httpsTunnel.public_url
                break
            }
        } catch {}
        if ($bootstrap.HasExited) { break }
    }
} finally {
    try { if (-not $bootstrap.HasExited) { Stop-Process -Id $bootstrap.Id -Force -ErrorAction SilentlyContinue } } catch {}
}

if (-not $publicUrl) {
    $details = ''
    if (Test-Path $bootstrapErr) { $details = (Get-Content $bootstrapErr -Tail 20) -join "`n" }
    Remove-Item $BootstrapConfig -Force -ErrorAction SilentlyContinue
    Pause-Exit ("Could not obtain an ngrok public URL.`n" + $details)
}

Write-Host ('Fixed public origin: ' + $publicUrl) -ForegroundColor Green

$finalYaml = @"
version: 3
agent:
  authtoken: $(Quote-Yaml $token)
endpoints:
  - name: chatgpt-token-tracker
    url: $(Quote-Yaml $publicUrl)
    upstream:
      url: 'http://127.0.0.1:8787'
"@
Set-Content -Path $NgrokConfig -Value $finalYaml -Encoding UTF8
Remove-Item $BootstrapConfig -Force -ErrorAction SilentlyContinue
$token = $null
$secureToken.Dispose()

try {
    $meSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $systemSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
    $acl = New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($meSid, $systemSid)) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -Path $NgrokConfig -AclObject $acl
} catch {
    Write-Host 'Warning: could not tighten ngrok.yml ACL; setup will continue.' -ForegroundColor Yellow
}

Write-Host 'Validating ngrok configuration...'
& $ngrokPath config check --config $NgrokConfig
if ($LASTEXITCODE -ne 0) { Pause-Exit 'ngrok config validation failed.' }

$runtime = [ordered]@{
    nodePath = $nodePath
    ngrokPath = $ngrokPath
    publicOrigin = $publicUrl
    mcpUrl = ($publicUrl.TrimEnd('/') + '/mcp')
}
$runtime | ConvertTo-Json | Set-Content -Path $RuntimeFile -Encoding UTF8
Set-Content -Path $FixedUrlFile -Value $runtime.mcpUrl -Encoding UTF8

Write-Host 'Registering Windows startup task...' -ForegroundColor Yellow
$powerShellExe = Join-Path $PSHOME 'powershell.exe'
$supervisorPath = Join-Path $Root 'run-fixed-supervisor.ps1'
$action = New-ScheduledTaskAction -Execute $powerShellExe -Argument ('-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $supervisorPath)
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Starts the ChatGPT daily token MCP server and its fixed ngrok endpoint at Windows startup.' -Force | Out-Null

# Restart the listener on 8787 so the newly edited server code is definitely loaded.
try {
    if (Test-LocalServer) {
        $listeners = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
        foreach ($listener in $listeners) {
            if ($listener.OwningProcess -and $listener.OwningProcess -ne $PID) {
                Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
            }
        }
        Start-Sleep -Seconds 1
    }
} catch {
    Write-Host 'Warning: could not stop the previous local listener; the startup supervisor will retry.' -ForegroundColor Yellow
}

Start-ScheduledTask -TaskName $TaskName

Write-Host 'Waiting for the permanent endpoint...' -ForegroundColor Yellow
$remoteOk = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri ($publicUrl.TrimEnd('/') + '/health') -TimeoutSec 5
        if ($r.StatusCode -eq 200) { $remoteOk = $true; break }
    } catch {}
}

if (-not $remoteOk) {
    Write-Host 'The startup task was created, but the public health check is not ready yet.' -ForegroundColor Yellow
    Write-Host ('Check log: ' + (Join-Path $DataDir 'fixed-supervisor.log'))
} else {
    Write-Host 'Public HTTPS health check: OK' -ForegroundColor Green
}

$mcpUrl = $runtime.mcpUrl
try { Set-Clipboard -Value $mcpUrl } catch {}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host ' FIXED CHATGPT MCP URL' -ForegroundColor Green
Write-Host (' ' + $mcpUrl) -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Green
Write-Host 'The URL was copied to the clipboard.'
Write-Host 'Windows startup task: ChatGPT-Token-Tracker-Fixed'
Write-Host 'You can now replace the old lhr.life URL in ChatGPT with this URL.'
Write-Host ''
Write-Host 'Press Enter to close.'
[void](Read-Host)
