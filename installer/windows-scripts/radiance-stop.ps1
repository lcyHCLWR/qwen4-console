$ErrorActionPreference = 'SilentlyContinue'
$Base = 'http://127.0.0.1:8000'
$Distro = 'Ubuntu-24.04'

Write-Host ""
Write-Host "  Radiance / WSL2 -- stop" -ForegroundColor Cyan
Write-Host "  ----------------------------------------" -ForegroundColor DarkGray

$alive = $false
try { Invoke-RestMethod -Uri "$Base/v1/models" -TimeoutSec 2 | Out-Null; $alive = $true } catch { }

if ($alive) {
    Write-Host "  正在停止 Radiance（会先保存缓存）..." -ForegroundColor Yellow
    & wsl.exe -d $Distro -- /opt/stop-radiance-graceful.sh 2>&1 | ForEach-Object {
        Write-Host ("  " + ($_ -replace '\s+$',''))
    }
} else {
    Write-Host "  Radiance 当前没有运行" -ForegroundColor Yellow
}

# 即使 Radiance 没运行，也把 WSL 关掉，确保没有 vmmem 残留。
& wsl.exe --shutdown 2>&1 | Out-Null

Start-Sleep -Seconds 2
$still = $false
try { Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 2 | Out-Null; $still = $true } catch { }

if ($still) {
    Write-Host "  警告：端口 8000 仍有响应" -ForegroundColor Red
} else {
    Write-Host "  已关闭 Radiance，WSL 已停止" -ForegroundColor Green
}
Write-Host ""
Start-Sleep -Seconds 3