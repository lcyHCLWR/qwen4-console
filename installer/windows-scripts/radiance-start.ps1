# radiance-start.ps1 -- start Radiance inside WSL with a live progress window.
#   -WatchOnly : do not start anything, just watch until the server answers (the DSH
#                plugin uses this when it starts the engine itself).
# Written as UTF-8 with BOM: powershell.exe 5.1 reads BOM-less files as ANSI.
param([switch]$WatchOnly, [string]$Config = '/opt/qwen4-uncensored-iq4r.yaml')

$ErrorActionPreference = 'SilentlyContinue'
$Base = 'http://127.0.0.1:8000'
$Distro = 'Ubuntu-24.04'

function Get-Model {
    try {
        $r = Invoke-RestMethod -Uri "$Base/v1/models" -TimeoutSec 2
        return $r.data[0].id
    } catch { return $null }
}

Write-Host ""
Write-Host "  Radiance / WSL2" -ForegroundColor Cyan
Write-Host "  ----------------------------------------" -ForegroundColor DarkGray

$running = Get-Model
if ($running -and $WatchOnly) {
    Write-Host "  已经在运行：$running" -ForegroundColor Green
    Start-Sleep -Seconds 2
    exit 0
}

if (-not $WatchOnly) {
    if ($running) {
        Write-Host "  已经在运行：$running" -ForegroundColor Green
        Write-Host "  $Base/v1" -ForegroundColor DarkGray
        Write-Host ""
        Start-Sleep -Seconds 3
        exit 0
    }
    Write-Host "  启动中（首次约 40 秒，冷读大配置可能更久）..." -ForegroundColor Yellow
} else {
    Write-Host "  Radiance 正在自动启动（DSH 触发）..." -ForegroundColor Yellow
}

$t0 = Get-Date
if (-not $WatchOnly) {
    & wsl.exe -d $Distro -- env "RADIANCE_CONFIG=$Config" /opt/start-radiance-bg.sh 2>&1 | Out-Null
}

$model = $null
$last = -5
while (-not $model) {
    Start-Sleep -Seconds 1
    $sec = [int]((Get-Date) - $t0).TotalSeconds
    $model = Get-Model
    if (-not $model -and $sec -ge 1 -and ($sec % 5) -eq 0 -and $sec -ne $last) {
        $last = $sec
        Write-Host ("  [{0,3}s] 等待引擎就绪" -f $sec) -ForegroundColor DarkGray
    }
    if ($sec -gt 300) {
        Write-Host ""
        Write-Host "  超时 300 秒还没起来，最近日志：" -ForegroundColor Red
        & wsl.exe -d $Distro -- bash -c 'tail -12 /opt/logs/radiance.log' 2>&1 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
        Write-Host ""
        Read-Host "  按回车关闭"
        exit 1
    }
}

$sec = [int]((Get-Date) - $t0).TotalSeconds
Write-Host ("  [{0,3}s] 就绪  {1}" -f $sec, $model) -ForegroundColor Green
Write-Host "  $Base/v1" -ForegroundColor DarkGray

& wsl.exe -d $Distro -- bash -c "grep -a 'prefix cache: loaded' /opt/logs/radiance.log | tail -1; grep -a 'loaded on card' /opt/logs/radiance.log | tail -1" 2>&1 |
    Where-Object { $_ } | ForEach-Object { Write-Host ("  " + $_.Trim()) -ForegroundColor DarkGray }

Write-Host ""
$wait = if ($WatchOnly) { 4 } else { 5 }
Write-Host "  这个窗口 $wait 秒后自动关闭（服务在后台继续跑）" -ForegroundColor DarkGray
Start-Sleep -Seconds $wait
