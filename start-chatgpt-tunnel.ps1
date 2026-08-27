$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$LocalOrigin = 'http://127.0.0.1:8787'
$HealthUrl = "$LocalOrigin/health"
$UrlFile = Join-Path $Root 'data\latest-public-mcp-url.txt'

function Test-TokenServer {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $HealthUrl -TimeoutSec 2
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

Write-Host '=== ChatGPT Daily Token MCP Connector ===' -ForegroundColor Cyan

if (-not (Test-TokenServer)) {
    Write-Host 'Starting local MCP server...'
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $node) {
        $fallbackNode = 'D:\Node.js\node.exe'
        if (Test-Path $fallbackNode) {
            $nodePath = $fallbackNode
        }
        else {
            throw 'node.exe was not found. Install Node.js first.'
        }
    }
    else {
        $nodePath = $node.Source
    }

    Start-Process -FilePath $nodePath -ArgumentList 'src/server.js' -WorkingDirectory $Root -WindowStyle Hidden | Out-Null

    $ready = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-TokenServer) {
            $ready = $true
            break
        }
    }

    if (-not $ready) {
        throw 'Local MCP server failed to start on port 8787.'
    }
}

Write-Host 'Local MCP: OK' -ForegroundColor Green

$ssh = Get-Command ssh.exe -ErrorAction SilentlyContinue
if (-not $ssh) {
    throw 'Windows OpenSSH client (ssh.exe) was not found.'
}

$directory = Split-Path -Parent $UrlFile
if (-not (Test-Path $directory)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
}

if (Test-Path $UrlFile) {
    Remove-Item $UrlFile -Force -ErrorAction SilentlyContinue
}

Write-Host 'Opening HTTPS tunnel...' -ForegroundColor Yellow
Write-Host 'The first connection can take a few seconds.'
Write-Host ''

$shown = $false
$sshArgs = @(
    '-T',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ExitOnForwardFailure=yes',
    '-R', '80:127.0.0.1:8787',
    'nokey@localhost.run'
)

try {
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $ssh.Source @sshArgs 2>&1 | ForEach-Object {
        $line = $_.ToString()
        Write-Host $line

        if (-not $shown -and $line -match 'tunneled with tls termination,\s*(https://[A-Za-z0-9.-]+)') {
            $shown = $true
            $mcpUrl = "$($Matches[1])/mcp"
            Set-Content -Path $UrlFile -Value $mcpUrl -Encoding UTF8
            try { Set-Clipboard -Value $mcpUrl } catch {}

            Write-Host ''
            Write-Host '============================================================' -ForegroundColor Green
            Write-Host 'ChatGPT MCP URL (copied to clipboard):' -ForegroundColor Green
            Write-Host $mcpUrl -ForegroundColor Cyan
            Write-Host '============================================================' -ForegroundColor Green
            Write-Host 'Keep this window open. Closing it stops the temporary URL.' -ForegroundColor Yellow
            Write-Host ''
        }
    }
}
finally {
    $ErrorActionPreference = $previousErrorActionPreference
    Write-Host ''
    Write-Host 'Public tunnel stopped. Run this script again for a new URL.' -ForegroundColor Yellow
}
