# radiance-stop.ps1 -- stop the WSL Radiance server, waiting for the prefix cache to be written.
# ASCII-only source on purpose: powershell.exe 5.1 reads BOM-less files as ANSI.
$ErrorActionPreference = 'SilentlyContinue'
$Base = 'http://127.0.0.1:8000'
$Distro = 'Ubuntu-24.04'

Write-Host ""
Write-Host "  Radiance / WSL2 -- stop" -ForegroundColor Cyan
Write-Host "  ----------------------------------------" -ForegroundColor DarkGray

$alive = $false
try { Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 2 | Out-Null; $alive = $true } catch { }

if (-not $alive) {
    Write-Host "  没有在运行" -ForegroundColor Yellow
    Write-Host ""
    Start-Sleep -Seconds 2
    exit 0
}

Write-Host "  正在停止（会等它把对话缓存写盘，最多 60 秒）..." -ForegroundColor Yellow

# Run the stop script and stream its progress lines to this window.
& wsl.exe -d $Distro -- bash -c '/opt/stop-radiance.sh' 2>&1 | ForEach-Object {
    if ($_ -match '等待退出') { Write-Host ("  " + $_.Trim()) -ForegroundColor DarkGray }
    else { Write-Host ("  " + $_.Trim()) }
}

$still = $false
try { Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 2 | Out-Null; $still = $true } catch { }

if ($still) {
    Write-Host "  仍在运行，请重试或手动检查" -ForegroundColor Red
} else {
    Write-Host "  已停止" -ForegroundColor Green
    & wsl.exe -d $Distro -- bash -c 'ls -lh /opt/prefix-cache.bin 2>/dev/null | awk "{print \"  存档: \" \$5}"' 2>&1 |
        Where-Object { $_ } | ForEach-Object { Write-Host $_.Trim() -ForegroundColor DarkGray }
}

Write-Host ""
Write-Host "  3 秒后关闭" -ForegroundColor DarkGray
Start-Sleep -Seconds 3
