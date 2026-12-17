# ============================================================================
#  Qwen4 一键安装（下载版）
#  只带脚本（约 1 MB）：自动联网下载 ROCm 7.2.4 / Radiance v2.9.0 源码 / 两个 Qwen4
#  模型（约 81 GB），然后按当前调定配置装好 WSL、引擎、模型、DSH 调试台与模型接入。
#
#  用法：双击 开始安装.bat
#  断点：进度记在 安装状态.json（记住两个目录 + 每步完成情况）；中断后重跑自动续装。
#  重启：需要重启才生效的步骤会保存状态并登记“登录后自动续装”，重启后不会从头再来。
# ============================================================================
param([switch]$Auto)

$ErrorActionPreference = 'Stop'
$Root       = $PSScriptRoot
$DataDir    = Join-Path $env:USERPROFILE '.dsh\qwen4-console'
$LogFile    = Join-Path $DataDir 'install.log'
$StateFile  = Join-Path $DataDir 'install-state.json'
$LockFile   = Join-Path $DataDir 'install.lock'
$Dist       = 'Ubuntu-24.04'
$WslOpt     = "\\wsl.localhost\$Dist\opt"
$ModelCfg   = '/opt/qwen4-uncensored-iq4r.yaml'
$StepTotal  = 14
$SourceTar  = 'radiance-v2.9.0.tar.gz'
$SourceUrl  = 'https://codeberg.org/StillDeadcode/radiance/archive/v2.9.0.tar.gz'

$ModelList = @(
    [pscustomobject]@{ Key = 'iq4r'; Title = 'IQ4R'; Repo = 'davetha/Qwen4-35B-A3B-Uncensored-Radiance-IQ4R-V4'; File = 'qwen4-35b-a3b-uncensored-iq4r-v4.rad'; Size = [int64]42733756416; Sha = '4fd31bc8acc51bae27123b3f3bb301807ed1568717dbe4bdc230a4ff87703095' },
    [pscustomobject]@{ Key = 'iq3r'; Title = 'IQ3R'; Repo = 'davetha/Qwen4-35B-A3B-Uncensored-Radiance-IQ3R-V4-DFlash2'; File = 'qwen4-35b-a3b-uncensored-iq3r-v4-df2.rad'; Size = [int64]38763888640; Sha = 'c4877d40145e7c96e975fd49c609ec4c8daf7afd84f84330839f4cdb87f444c6' }
)

# ---- 日志 / 进度 ------------------------------------------------------------
function Init-Log {
    $header = "`n================================================================" +
        "`n  Qwen4 一键安装（下载版）   $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" +
        "`n  包目录：$Root" +
        "`n================================================================"
    if (Test-Path -LiteralPath $LogFile) { Add-Content -LiteralPath $LogFile -Value $header -Encoding utf8 }
    else { Set-Content -LiteralPath $LogFile -Value $header -Encoding utf8 }
}
function Log {
    param([string]$Msg, [string]$Color = 'Gray')
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Msg
    Write-Host $line -ForegroundColor $Color
    try { Add-Content -LiteralPath $LogFile -Value $line -Encoding utf8 } catch { }
}
function Sub { param([string]$Msg, [string]$Color = 'DarkGray') Log "    $Msg" $Color }
function Ok  { param([string]$Msg) Sub $Msg 'Green' }
function Bad { param([string]$Msg) Sub $Msg 'Red' }

function Step {
    param([int]$No, [string]$Name)
    Log ''
    Log "[$No/$StepTotal] $Name" 'Cyan'
    Log ('-' * 62) 'DarkGray'
    try { Write-Progress -Activity 'Qwen4 一键安装' -Status "[$No/$StepTotal] $Name" -PercentComplete ([int]($No * 100 / $StepTotal)) } catch { }
}

# ---- 状态 ------------------------------------------------------------------
function Read-State {
    if (Test-Path -LiteralPath $StateFile) {
        try {
            $s = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($s -and $s.done) { return $s }
        } catch { }
    }
    return $null
}
function New-State {
    return [pscustomobject]@{
        version     = 1
        downloadDir = $null
        installDir  = $null
        done        = [pscustomobject]@{}
        rebootPending = $false
        reboots     = 0
    }
}
function Save-State {
    try {
        [System.IO.File]::WriteAllText($StateFile, ($script:State | ConvertTo-Json -Depth 8), [System.Text.UTF8Encoding]::new($false))
    } catch { }
}
function Stage-Done([string]$key) {
    $p = $script:State.done.PSObject.Properties[$key]
    if ($p -and $p.Value) { return $true }
    return $false
}
function Set-StageDone([string]$key) {
    if ($script:State.done.PSObject.Properties.Name -contains $key) { $script:State.done.$key = $true }
    else { $script:State.done | Add-Member -NotePropertyName $key -NotePropertyValue $true }
    Save-State
}
function Do-Stage([int]$no, [string]$key, [string]$title, [scriptblock]$body) {
    if (Stage-Done $key) { Log "[$no/$StepTotal] $title —— 已完成，跳过" 'DarkGray'; return }
    Step $no $title
    & $body
    Set-StageDone $key
}

# ---- 基础工具 --------------------------------------------------------------
function Confirm-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Find-Dsh {
    $result = [pscustomobject]@{ Node = $null; Pnpm = $null; ProfileDir = $null; ProfileName = $null }
    if ($env:DSH_PROFILE_DIR -and (Test-Path $env:DSH_PROFILE_DIR)) {
        $result.ProfileDir = $env:DSH_PROFILE_DIR
        $result.ProfileName = $env:DSH_PROFILE
    } else {
        $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
        $profiles = Join-Path $dshHome 'profiles'
        if (Test-Path $profiles) {
            $preferred = Join-Path $profiles 'desktop'
            if (Test-Path $preferred) { $result.ProfileDir = $preferred; $result.ProfileName = 'desktop' }
            else {
                $first = Get-ChildItem $profiles -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($first) { $result.ProfileDir = $first.FullName; $result.ProfileName = $first.Name }
            }
        }
    }
    if ($env:DSH_NODE_EXECUTABLE -and (Test-Path $env:DSH_NODE_EXECUTABLE)) { $result.Node = $env:DSH_NODE_EXECUTABLE }
    $installDir = $null
    $roots = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($root in $roots) {
        Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object {
            $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
            if ($p.DisplayName -like '*DeepSeek Harness*') {
                foreach ($cand in @($p.DisplayIcon, $p.InstallLocation)) {
                    if (-not $cand) { continue }
                    $cand = (($cand -replace '"', '').Split(','))[0].Trim()
                    if ($cand -like '*.exe') { if (Test-Path $cand) { $installDir = Split-Path $cand -Parent; break } }
                    elseif (Test-Path (Join-Path $cand 'DeepSeek Harness.exe')) { $installDir = $cand; break }
                }
            }
            if ($installDir) { break }
        }
        if ($installDir) { break }
    }
    if (-not $installDir) {
        foreach ($cand in @(
            'D:\DEEPSEEK',
            (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
            'C:\Program Files\DeepSeek Harness',
            'C:\Program Files (x86)\DeepSeek Harness'
        )) {
            if (Test-Path (Join-Path $cand 'DeepSeek Harness.exe')) { $installDir = $cand; break }
        }
    }
    if ($installDir) {
        if (-not $result.Node) {
            $exe = Join-Path $installDir 'DeepSeek Harness.exe'
            if (Test-Path $exe) { $result.Node = $exe }
        }
        $pnpm = Join-Path $installDir 'resources\runtime\primary-runtime\dependencies\pnpm\dist\pnpm.mjs'
        if (-not (Test-Path $pnpm)) { $pnpm = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\dist\pnpm.mjs' }
        if (Test-Path $pnpm) { $result.Pnpm = $pnpm }
    }
    return $result
}

function Get-FreeGB([string]$Path) {
    try {
        $root = [System.IO.Path]::GetPathRoot((Resolve-Path -LiteralPath $Path).Path)
        $di = New-Object System.IO.DriveInfo($root)
        return [math]::Round($di.AvailableFreeSpace / 1GB, 1)
    } catch { return -1 }
}

function Test-DirWritable([string]$Path) {
    try {
        if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
        $probe = Join-Path $Path '.qwen4-write-test'
        [System.IO.File]::WriteAllText($probe, 'ok')
        Remove-Item -LiteralPath $probe -Force
        return $true
    } catch { return $false }
}

function Read-DirPath([string]$Prompt, [string]$Example) {
    while ($true) {
        Write-Host ''
        Write-Host "  $Prompt" -ForegroundColor White
        Write-Host "  （例如 $Example；也可以把文件夹拖进本窗口后回车）" -ForegroundColor DarkGray
        $ans = Read-Host '  请输入路径'
        $t = "$ans".Trim().Trim('"').Trim("'")
        if ($t -eq '') { Write-Host '  不能为空，请手动输入一个目录。' -ForegroundColor Yellow; continue }
        if ($t -notmatch '^[A-Za-z]:\\') { Write-Host '  请输入带盘符的完整路径（如 D:\Qwen4Downloads）。' -ForegroundColor Yellow; continue }
        $t = $t.TrimEnd('\')
        if ($t -match '^[A-Za-z]:$') { $t += '\' }
        if (-not (Test-DirWritable $t)) { Write-Host '  这个目录不存在且创建/写入失败，换一个。' -ForegroundColor Red; continue }
        return (Resolve-Path -LiteralPath $t).Path
    }
}

function Convert-ToWslPath([string]$WinPath) {
    $p = $WinPath.Trim() -replace '\\', '/'
    if ($p -match '^([A-Za-z]):/(.*)$') { return "/mnt/$($Matches[1].ToLower())/$($Matches[2])" }
    return $null
}

function Get-VramMiB {
    try {
        $qw = Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\*' -ErrorAction SilentlyContinue |
            Get-ItemProperty -ErrorAction SilentlyContinue |
            ForEach-Object { $_.'HardwareInformation.qwMemorySize' } |
            Where-Object { $_ } | Measure-Object -Maximum -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty Maximum
        if ($qw) { return [int][math]::Floor($qw / 1MB) }
    } catch { }
    return 0
}

# ---- WSL --------------------------------------------------------------------
function Wsl-List {
    try {
        $out = & wsl.exe -l -q 2>$null
        $txt = (($out | Out-String) -replace "`0", '')
        return $txt
    } catch { return '' }
}
function Test-WslRuns {
    try {
        $out = & wsl.exe -d $Dist -u root -- echo ok 2>&1
        if (($out -match '(?m)^ok\s*$') -and ($LASTEXITCODE -eq 0)) { return $true }
    } catch { }
    return $false
}
function Invoke-WslStage([string]$Stage, [string]$Label, [string]$Arg = '', [int]$TimeoutMin = 90) {
    $wargs = @('-d', $Dist, '-u', 'root', '--', 'bash', '/opt/qwen4-setup/install-wsl.sh', $Stage)
    if ($Arg -ne '') { $wargs += $Arg }
    $t0 = Get-Date
    # 别用 Start-Process -PassThru：PowerShell 5.1 里它的 ExitCode 是空值（成功也被判失败）。用 ProcessStartInfo 自己起。
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'wsl.exe'
    $psi.Arguments = (($wargs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { "$_" } }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $false
    $p = [System.Diagnostics.Process]::Start($psi)
    while (-not $p.HasExited) {
        Start-Sleep -Seconds 10
        $sec = [int]((Get-Date) - $t0).TotalSeconds
        try {
            Write-Progress -Activity "Qwen4 安装：$Label" -Status ("已进行 {0} 分 {1} 秒…" -f [math]::Floor($sec / 60), ($sec % 60)) -PercentComplete -1
        } catch { }
        if ($sec -gt ($TimeoutMin * 60)) {
            try { $p.Kill() } catch { }
            try { Write-Progress -Activity "Qwen4 安装：$Label" -Completed } catch { }
            throw "$Label 超时（超过 $TimeoutMin 分钟）"
        }
    }
    $p.WaitForExit()
    try { Write-Progress -Activity "Qwen4 安装：$Label" -Completed } catch { }
    $code = $p.ExitCode
    if ($code -ne 0) { throw "$Label 失败（exit $code）" }
}
function Invoke-WslStageQuick([string]$Stage, [string]$Label) {
    & wsl.exe -d $Dist -u root -- bash /opt/qwen4-setup/install-wsl.sh $Stage 2>&1 | ForEach-Object { Sub "$_" }
    if ($LASTEXITCODE -ne 0) { throw "$Label 失败（exit $LASTEXITCODE）" }
}
function Ensure-WslSetup {
    try { & wsl.exe -d $Dist -u root -- echo ok 2>$null | Out-Null } catch { }
    $wslSetup = Join-Path $WslOpt 'qwen4-setup'
    New-Item -ItemType Directory -Force -Path $wslSetup | Out-Null
    Copy-Item -LiteralPath (Join-Path $Root 'wsl-opt\install-wsl.sh') -Destination (Join-Path $wslSetup 'install-wsl.sh') -Force
    $dlWsl = Convert-ToWslPath $script:State.downloadDir
    $pkgWsl = Convert-ToWslPath $Root
    if (-not $dlWsl -or -not $pkgWsl) { throw '路径转换失败：下载目录和本安装程序必须放在本地盘符（如 D:\…）' }
    $lines = @(
        "DL_WSL=`"$dlWsl`"",
        "PKG_WSL=`"$pkgWsl`"",
        "VMIB=$script:Vmib"
    )
    [System.IO.File]::WriteAllText((Join-Path $wslSetup 'config.env'), (($lines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
}
function Get-WslFileSize([string]$Path) {
    try {
        $out = & wsl.exe -d $Dist -u root -- stat -c%s $Path 2>$null
        $s = ("$out" -split "`n" | Where-Object { $_ -match '^\s*\d+\s*$' } | Select-Object -Last 1)
        if ($s) { return [int64]$s.Trim() }
    } catch { }
    return -1
}

# ---- 重启/续装 --------------------------------------------------------------
function Register-ResumeTask {
    $arg = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Auto"
    $done = $false
    try {
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
        $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
        Register-ScheduledTask -TaskName 'Qwen4InstallResume' -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
        $done = $true
        Log '    已登记：下次登录后自动接着安装（计划任务 Qwen4InstallResume）' 'DarkGray'
    } catch { }
    if (-not $done) {
        try {
            $runOnce = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
            Set-ItemProperty -Path $runOnce -Name 'Qwen4InstallResume' -Value "powershell.exe $arg" -Force
            Log '    已登记：下次登录后自动接着安装（RunOnce；若弹 UAC 请点「是」）' 'DarkGray'
        } catch {
            Log '    登记自动续装失败：重启后请手动双击 开始安装.bat，已完成的步骤会自动跳过。' 'Yellow'
        }
    }
}
function Invoke-WslRebootOrFail([string]$Why) {
    $reboots = 0
    if ($script:State.PSObject.Properties.Name -contains 'reboots') { $reboots = [int]$script:State.reboots }
    if ($reboots -ge 1) {
        throw '重启后 WSL 仍然无法启动。请检查：① BIOS 里是否开启虚拟化（AMD SVM）；② Windows 功能里启用「适用于 Linux 的 Windows 子系统」和「虚拟机平台」；③ 重启后再运行 开始安装.bat。'
    }
    Invoke-RebootFlow $Why
}

function Invoke-RebootFlow([string]$Why) {
    Log "    ⚠ $Why" 'Yellow'
    $script:State.rebootPending = $true
    $reboots = 0
    if ($script:State.PSObject.Properties.Name -contains 'reboots') { $reboots = [int]$script:State.reboots }
    if ($script:State.PSObject.Properties.Name -contains 'reboots') { $script:State.reboots = $reboots + 1 }
    else { $script:State | Add-Member -NotePropertyName reboots -NotePropertyValue ($reboots + 1) }
    Save-State
    Register-ResumeTask
    $r = Read-Host '    现在重启电脑吗？[Y/n]（重启并登录后会自动续装；也可以稍后双击 开始安装.bat）'
    if ("$r" -notmatch '^(n|N)') {
        Log '    正在重启…' 'White'
        Restart-Computer -Force
        exit 0
    }
    Log '    稍后请重启电脑；重启登录后会自动续装（也可以手动双击 开始安装.bat）。' 'White'
    Log ''
    Read-Host '  按回车退出'
    exit 0
}

# ---- 下载 --------------------------------------------------------------------
function Write-Utf8File([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, [System.Text.UTF8Encoding]::new($false))
}
function Test-Sha256([string]$Path, [string]$Expected) {
    Log '    校验 SHA256（40 GB 文件约 1–3 分钟）…' 'DarkGray'
    $h = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
    if ($h -eq $Expected.ToLower()) { Ok 'SHA256 校验通过'; return $true }
    Bad "SHA256 不匹配（$h）"
    return $false
}
function Invoke-Download([string[]]$Urls, [string]$Dest, [int64]$ExpectedSize, [string]$Title) {
    $curl = (Get-Command curl.exe -ErrorAction SilentlyContinue)
    if (-not $curl) { throw '找不到 curl.exe（需要 Windows 10 1803 及以上自带的 curl）' }
    $dir = Split-Path -Parent $Dest
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $lastErr = ''
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        foreach ($url in $Urls) {
            $existing = [int64]0
            if (Test-Path -LiteralPath $Dest) { $existing = (Get-Item -LiteralPath $Dest).Length }
            if ($ExpectedSize -gt 0 -and $existing -eq $ExpectedSize) { return }
            Sub ("下载 {0}（第 {1} 轮，续传起点 {2:N2} GB）← {3}" -f $Title, $attempt, ($existing / 1GB), $url)
            $cargs = @('-L', '-C', '-', '-f', '--retry', '5', '--retry-delay', '3', '-sS', '-o', "`"$Dest`"", "`"$url`"")
            # 别用 Start-Process -PassThru：PS 5.1 的 ExitCode 是空值 → 下载完会被误判失败、多打一行假警报。用 ProcessStartInfo 自己起。
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $curl.Source
            $psi.Arguments = ($cargs -join ' ')
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $false
            $p = [System.Diagnostics.Process]::Start($psi)
            $lastSize = $existing
            $lastT = Get-Date
            while (-not $p.HasExited) {
                Start-Sleep -Milliseconds 800
                if ($p.HasExited) { break }
                $sz = if (Test-Path -LiteralPath $Dest) { (Get-Item -LiteralPath $Dest).Length } else { [int64]0 }
                $now = Get-Date
                $dt = ($now - $lastT).TotalSeconds
                if ($dt -ge 1.0) {
                    $speed = [double]($sz - $lastSize) / $dt
                    $lastSize = $sz; $lastT = $now
                    $pct = -1
                    if ($ExpectedSize -gt 0) { $pct = [int][math]::Min(100, [math]::Floor($sz * 100 / $ExpectedSize)) }
                    if ($ExpectedSize -gt 0) {
                        $status = '{0:N2} / {1:N2} GB  {2:N1} MB/s' -f ($sz / 1GB), ($ExpectedSize / 1GB), ($speed / 1MB)
                        if ($speed -gt 0) {
                            $eta = [int](($ExpectedSize - $sz) / $speed)
                            $status += ('  剩余约 {0} 分 {1} 秒' -f [math]::Floor($eta / 60), ($eta % 60))
                        }
                    } else {
                        $status = '{0:N2} GB  {1:N1} MB/s' -f ($sz / 1GB), ($speed / 1MB)
                    }
                    try { Write-Progress -Activity "下载：$Title" -Status $status -PercentComplete $pct } catch { }
                }
            }
            $p.WaitForExit()
            $code = $p.ExitCode
            try { Write-Progress -Activity "下载：$Title" -Completed } catch { }
            $sz = if (Test-Path -LiteralPath $Dest) { (Get-Item -LiteralPath $Dest).Length } else { [int64]0 }
            if ($code -eq 0 -and ($ExpectedSize -le 0 -or $sz -eq $ExpectedSize)) {
                Ok ("下载完成：{0}（{1:N2} GB）" -f $Title, ($sz / 1GB))
                return
            }
            $lastErr = "curl exit $code，已下载 $([math]::Round($sz / 1GB, 2)) GB"
            Log "    这一段没成功（$lastErr），换源/重试…" 'Yellow'
            if ($code -eq 33) { Remove-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue }
        }
        Start-Sleep -Seconds 3
    }
    throw "下载失败：$Title（$lastErr）。网络恢复后重新双击 开始安装.bat 会自动续传，不会重下已下载的部分。"
}
function Show-NetMonitor {
    $curl = (Get-Command curl.exe -ErrorAction SilentlyContinue)
    if (-not $curl) { return }
    $m = $ModelList[0]
    $items = @(
        @{ Name = 'hf-mirror.com（模型）'; Url = "https://hf-mirror.com/$($m.Repo)/resolve/main/$($m.File)" },
        @{ Name = 'huggingface.co（模型备用）'; Url = "https://huggingface.co/$($m.Repo)/resolve/main/$($m.File)" },
        @{ Name = 'repo.radeon.com（ROCm）'; Url = 'https://repo.radeon.com/rocm/rocm.gpg.key' },
        @{ Name = 'codeberg.org（源码，备用）'; Url = $SourceUrl }
    )
    Log '  下载源监测：' 'DarkGray'
    foreach ($it in $items) {
        try {
            $code = & $curl.Source -s -o NUL -w '%{http_code}' -m 15 -I -L $it.Url 2>$null
            if ("$code" -match '^[23]\d\d$') { Sub ("源 {0}：通（HTTP {1}）" -f $it.Name, $code) 'Green' }
            else { Sub ("源 {0}：不通（HTTP {1}）→ 用备用源" -f $it.Name, $code) 'Yellow' }
        } catch { Sub ("源 {0}：不通 → 用备用源" -f $it.Name) 'Yellow' }
    }
}

function Test-ModelNet {
    $curl = (Get-Command curl.exe -ErrorAction SilentlyContinue)
    if (-not $curl) { return $false }
    $m = $ModelList[0]
    foreach ($base in @('https://hf-mirror.com', 'https://huggingface.co')) {
        try {
            $u = "$base/$($m.Repo)/resolve/main/$($m.File)"
            $code = & $curl.Source -s -o NUL -w '%{http_code}' -m 15 -I -L $u 2>$null
            if ("$code" -match '^[23]\d\d$') { return $true }
        } catch { }
    }
    return $false
}

# ---- DSH 插件 / 模型接入 -----------------------------------------------------
function Install-Plugin {
    $pkgSrc = Join-Path $Root 'dsh\qwen4-console'
    $pkgDir = Join-Path $script:State.installDir 'qwen4-console'
    $sub = $script:Dsh.ProfileDir
    $pkgJson = Join-Path $sub 'package.json'
    if (-not (Test-Path $pkgJson)) { throw "profile 里没有 package.json：$sub" }
    if (-not (Test-Path $pkgSrc)) { throw '包里缺少 dsh\qwen4-console' }
    # 插件复制到安装目录（DSH 的 link: 指向这里），这样安装包文件夹以后删掉/挪走也不影响插件
    robocopy $pkgSrc $pkgDir /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw '复制 qwen4-console 插件到安装目录失败' }
    Ok "插件副本：$pkgDir"
    $pj = (Get-Content -LiteralPath $pkgJson -Raw -Encoding UTF8) | ConvertFrom-Json
    $changed = $false
    if (-not $pj.dependencies) { $pj | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) }
    $link = 'link:' + ($pkgDir -replace '\\', '/')
    $dep = $pj.dependencies.PSObject.Properties['qwen4-console']
    if (-not $dep) {
        Copy-Item $pkgJson "$pkgJson.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
        $pj.dependencies | Add-Member -NotePropertyName 'qwen4-console' -NotePropertyValue $link
        $changed = $true
        Ok "已登记依赖：qwen4-console → $pkgDir"
    } elseif ($dep.Value -ne $link) {
        Copy-Item $pkgJson "$pkgJson.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
        $pj.dependencies.'qwen4-console' = $link
        $changed = $true
        Ok "依赖路径已更新 → $pkgDir"
    } else { Ok '依赖已登记，跳过' }
    if (-not $pj.dsh) { $pj | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{ profile = [pscustomobject]@{ bundles = @() } }) }
    if (-not $pj.dsh.profile) { $pj.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{ bundles = @() }) }
    if (-not $pj.dsh.profile.PSObject.Properties['bundles']) { $pj.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue @() }
    if ($pj.dsh.profile.bundles -notcontains 'qwen4-console') {
        Copy-Item $pkgJson "$pkgJson.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
        $pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $_ }) + 'qwen4-console'
        $changed = $true
        Ok '已加入 dsh.profile.bundles'
    } else { Ok 'bundles 已包含，跳过' }
    if ($changed) { [System.IO.File]::WriteAllText($pkgJson, ($pj | ConvertTo-Json -Depth 30), [System.Text.UTF8Encoding]::new($false)) }
    if ($script:Dsh.Pnpm -and $script:Dsh.Node) {
        Sub 'pnpm install（profile 目录）…'
        $env:ELECTRON_RUN_AS_NODE = '1'
        Push-Location $sub
        try { & $script:Dsh.Node $script:Dsh.Pnpm install 2>&1 | Select-Object -Last 5 | ForEach-Object { Sub "$_" } }
        catch { Bad "pnpm install 失败：$_" }
        Pop-Location
        $env:ELECTRON_RUN_AS_NODE = $null
    }
    $nmLink = Join-Path $sub 'node_modules\qwen4-console'
    if (-not (Test-Path $nmLink)) {
        New-Item -ItemType Junction -Path $nmLink -Target $pkgDir -Force | Out-Null
        Ok '已创建 node_modules\qwen4-console 链接'
    } else { Ok 'node_modules\qwen4-console 就绪' }
}

function Install-Provider {
    $patchPath = Join-Path $script:Dsh.ProfileDir 'cordis.patch.yml'
    $insertSrc = Join-Path $Root 'dsh\profile-insert.yml'
    if (-not (Test-Path $insertSrc)) { throw '包里缺少 dsh\profile-insert.yml' }
    if (-not (Test-Path $patchPath)) { [System.IO.File]::WriteAllText($patchPath, '[]', [System.Text.UTF8Encoding]::new($false)) }
    $patchText = [System.IO.File]::ReadAllText($patchPath)
    if ($patchText.Trim() -eq '[]') { $patchText = '' }
    $insertText = ([System.IO.File]::ReadAllText($insertSrc)) -replace '(?m)^#.*$', ''
    $needAgent = $patchText -notmatch 'agent-default-model'
    $needProv = $patchText -notmatch 'llm-pi-ai-radiance'
    if (-not $needAgent -and -not $needProv) { Ok 'provider 与默认模型都已接入，跳过'; return }
    Copy-Item $patchPath "$patchPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
    $blocks = [regex]::Matches($insertText, '(?ms)^-(?=\s).*?(?=^-|\z)')
    foreach ($b in $blocks) {
        $txt = $b.Value.TrimEnd()
        if ($txt -match 'agent-default-model' -and $needAgent) {
            $patchText = $patchText.TrimEnd() + "`n" + $txt + "`n"
            Ok '已追加 agent-default-model（默认模型 = qwen4-iq4r-uncensored）'
        } elseif ($txt -match 'llm-pi-ai-radiance' -and $needProv) {
            $patchText = $patchText.TrimEnd() + "`n" + $txt + "`n"
            Ok '已追加 llm-pi-ai-radiance（IQ4R + IQ3R 两个模型）'
        }
    }
    [System.IO.File]::WriteAllText($patchPath, $patchText, [System.Text.UTF8Encoding]::new($false))
}

function Install-OneModel($m) {
    $wslModel = "/opt/models/$($m.File)"
    if ((Get-WslFileSize $wslModel) -eq $m.Size) {
        Ok ("模型已在 WSL /opt/models（{0:N1} GB），跳过" -f ($m.Size / 1GB))
        return
    }
    $dlDir = Join-Path $script:State.downloadDir 'models'
    New-Item -ItemType Directory -Force -Path $dlDir | Out-Null
    $dlFile = Join-Path $dlDir $m.File
    $needDownload = $true
    if (Test-Path -LiteralPath $dlFile) {
        $len = (Get-Item -LiteralPath $dlFile).Length
        if ($len -eq $m.Size) {
            Sub '发现已下载完整的文件，校验 SHA256…'
            if (Test-Sha256 $dlFile $m.Sha) { $needDownload = $false }
            else {
                Bad '已存在的下载文件校验失败，删除后重新下载'
                Remove-Item -LiteralPath $dlFile -Force
            }
        } else {
            Sub ("发现未完成的下载：{0:N2} / {1:N2} GB，将续传" -f ($len / 1GB), ($m.Size / 1GB))
        }
    }
    if ($needDownload) {
        $urls = @(
            "https://hf-mirror.com/$($m.Repo)/resolve/main/$($m.File)",
            "https://huggingface.co/$($m.Repo)/resolve/main/$($m.File)"
        )
        Invoke-Download -Urls $urls -Dest $dlFile -ExpectedSize $m.Size -Title ("模型 " + $m.Title)
        if (-not (Test-Sha256 $dlFile $m.Sha)) {
            Remove-Item -LiteralPath $dlFile -Force -ErrorAction SilentlyContinue
            throw '模型 SHA256 校验不通过（下载文件损坏），已删除；重跑会重新下载'
        }
    }
    Invoke-WslStage 'model' ("复制 {0} 模型进 WSL" -f $m.Title) $m.File 60
    if ((Get-WslFileSize $wslModel) -ne $m.Size) { throw '模型复制到 WSL 后大小不符' }
    Remove-Item -LiteralPath $dlFile -Force -ErrorAction SilentlyContinue
    Ok ("{0} 已安装到 WSL /opt/models（下载目录里的临时文件已清理）" -f $m.Title)
}

function Start-AndVerify {
    $health = $null
    try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 4 } catch { }
    if (-not ($health -and $health.status -eq 'ok')) {
        Sub "拉起 Radiance（$ModelCfg，首次加载模型约 1–3 分钟）…"
        & wsl.exe -d $Dist -u root -- env "RADIANCE_CONFIG=$ModelCfg" /opt/start-radiance-bg.sh 2>&1 | ForEach-Object { Sub "$_" }
    }
    $t0 = Get-Date
    $ready = $false
    while (((Get-Date) - $t0).TotalSeconds -lt 300) {
        Start-Sleep -Seconds 5
        $sec = [int]((Get-Date) - $t0).TotalSeconds
        try {
            $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 4
            if ($h.status -eq 'ok') { $ready = $true; break }
        } catch { }
        if ($sec % 15 -lt 5) { Sub "等待引擎就绪… ${sec}s" }
    }
    if (-not $ready) { throw '300 秒后 /health 仍未就绪 —— 看 \\wsl.localhost\Ubuntu-24.04\opt\logs\radiance.log' }
    Ok '引擎已就绪'
    $t0 = Get-Date
    $resident = $false
    while (((Get-Date) - $t0).TotalSeconds -lt 480) {
        Start-Sleep -Seconds 5
        $sec = [int]((Get-Date) - $t0).TotalSeconds
        try {
            $models = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/v1/models' -TimeoutSec 5
            foreach ($m in $models.data) {
                if ($m.state -eq 'resident') { $resident = $true; Ok "模型在役：$($m.id)" }
            }
            if ($resident) { break }
        } catch { }
        if ($sec % 15 -lt 5) { Sub "等待模型加载完成… ${sec}s" }
    }
    if (-not $resident) { throw '模型 480 秒内没有驻留 —— 看 /opt/logs/radiance.log' }
}

# ============================================================================
#  主流程
# ============================================================================
try { & chcp.com 65001 | Out-Null } catch { }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null }

Init-Log
Log '  Qwen4 一键安装（下载版）' 'White'
Log '  WSL/Ubuntu-24.04 → Radiance 2.9 → 两个 Qwen4 模型 → 调试台/DSH 接入' 'DarkGray'

if (-not (Confirm-Admin)) {
    Write-Host '  需要管理员权限（安装 WSL / 系统设置），正在请求提权…' -ForegroundColor Yellow
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
    if ($Auto) { $argList += '-Auto' }
    try { Start-Process powershell -Verb RunAs -ArgumentList $argList }
    catch { Write-Host '  提权失败，请右键 开始安装.bat → 以管理员身份运行' -ForegroundColor Red; Read-Host '  按回车退出'; exit 1 }
    exit 0
}

# 之前登记过的续装任务，这次用掉了就删掉
try { Unregister-ScheduledTask -TaskName 'Qwen4InstallResume' -Confirm:$false -ErrorAction SilentlyContinue } catch { }
try { Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -Name 'Qwen4InstallResume' -ErrorAction SilentlyContinue } catch { }

# 看门狗用：当前安装器 PID（调试台据此判断“安装中”）
try { Set-Content -LiteralPath $LockFile -Value $PID -Encoding Ascii } catch { }

$script:State = Read-State
if (-not $script:State) { $script:State = New-State }
if (-not ($script:State.PSObject.Properties.Name -contains 'reboots')) { $script:State | Add-Member -NotePropertyName reboots -NotePropertyValue 0 }
$script:State.rebootPending = $false
$script:Vmib = Get-VramMiB
$script:Dsh = Find-Dsh

# ---- 两个目录（手动选择，记在状态里） ----------------------------------------
if (-not $script:State.downloadDir) {
    $script:State.downloadDir = Read-DirPath '下载目录：模型 / 源码下载到这里（安装完成后会自动清理模型文件）' 'D:\Qwen4Downloads'
    Save-State
}
if (-not $script:State.installDir) {
    $script:State.installDir = Read-DirPath '安装目录：WSL 虚拟盘 + 启停脚本装到这里' 'D:\Qwen4'
    Save-State
}
if (-not (Test-DirWritable $script:State.downloadDir)) { throw "下载目录不可写：$($script:State.downloadDir)" }
if (-not (Test-DirWritable $script:State.installDir)) { throw "安装目录不可写：$($script:State.installDir)" }

Log ''
Log "  下载目录：$($script:State.downloadDir)" 'White'
Log "  安装目录：$($script:State.installDir)" 'White'
Log "  DSH profile：$(if ($script:Dsh.ProfileDir) { $script:Dsh.ProfileDir } else { '（未找到）' })" 'White'
Log ''

if (-not $script:Dsh.ProfileDir) {
    Bad '找不到 DSH profile —— 请先启动一次 DSH（任意会话），再运行本安装器'
    Log ''
    Read-Host '  按回车退出'
    exit 1
}

# ---- 环境检查（每次运行都做） ------------------------------------------------
$curl = Get-Command curl.exe -ErrorAction SilentlyContinue
if (-not $curl) { Bad '找不到 curl.exe —— 需要 Windows 10 1803 或更新版本'; Read-Host '  按回车退出'; exit 1 }
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { Bad '找不到 wsl.exe —— 需要 Windows 10 2004+ / Windows 11'; Read-Host '  按回车退出'; exit 1 }

# 硬件与默认配置的调校基准对照（32 GB 内存 / 24 GB 显存）；不达标只警告，不阻止
try {
    $ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
    if ($ramGB -gt 0 -and $ramGB -lt 24) { Bad "本机内存 $ramGB GB，低于默认配置的调校基准（32 GB）：加载可能吃力；装完可在调试台调低上下文 / KV。" }
    if ($script:Vmib -gt 0 -and $script:Vmib -lt 22000) { Bad "显存约 $([math]::Round($script:Vmib / 1024, 1)) GB，低于默认配置的调校基准（24 GB）：模型可能装不下；装完可在调试台换 i4r KV / 调低上下文。" }
} catch { }

# 下载源监测（只查一遍；模型源至少一个可达）
if (-not (Stage-Done 'verify')) {
    Show-NetMonitor
    $okNet = $false
    $tries = 0
    while (-not $okNet) {
        if (Test-ModelNet) { $okNet = $true; break }
        $tries++
        if ($tries -le 5) { Sub "下载源暂时连不上，5 秒后自动重试（$tries/5）…"; Start-Sleep -Seconds 5; continue }
        Bad '连不上模型下载源（hf-mirror.com / huggingface.co）'
        $r = Read-Host '  请检查网络后按回车重试；输入 q 回车退出'
        if ("$r" -match '^(q|Q)') { Log '已退出。'; exit 1 }
        $tries = 0
    }
    Ok '网络下载源可达'
}

# 磁盘空间检查
$dlGB = Get-FreeGB $script:State.downloadDir
$inGB = Get-FreeGB $script:State.installDir
$sameDrive = ([System.IO.Path]::GetPathRoot($script:State.downloadDir)) -ieq ([System.IO.Path]::GetPathRoot($script:State.installDir))
Sub ("可用空间：下载目录 {0} GB，安装目录 {1} GB{2}" -f $dlGB, $inGB, $(if ($sameDrive) { '（同一磁盘）' } else { '' }))
if (-not (Stage-Done 'verify')) {
    $needDl = 50; $needIn = 120
    if ($sameDrive) { $needDl = 160; $needIn = 0 }
    $short = $false
    if ($dlGB -ge 0 -and $dlGB -lt $needDl) { $short = $true }
    if ($inGB -ge 0 -and $inGB -lt $needIn) { $short = $true }
    if ($short) {
        Bad ("空间可能不够：下载目录建议 ≥ 50 GB，安装目录建议 ≥ 120 GB（同一磁盘时合计 ≥ 160 GB）。")
        $r = Read-Host '  仍然继续吗？[y/N]'
        if ("$r" -notmatch '^(y|Y)') { Log '已取消。'; exit 0 }
    }
}

# ---- 14 个步骤 --------------------------------------------------------------
try {
    Do-Stage 1 'wsl' 'WSL 与 Ubuntu-24.04' {
        $listed = $false
        try { $listed = ((Wsl-List) -match [regex]::Escape($Dist)) } catch { }
        if ($listed) {
            Ok "Ubuntu-24.04 已存在"
        } else {
            Log '    正在安装 Ubuntu-24.04（联网，几分钟）…' 'Yellow'
            $out = & wsl.exe --set-default-version 2 2>&1
            $out = & wsl.exe --install -d $Dist --no-launch 2>&1
            $code = $LASTEXITCODE
            $out | ForEach-Object { Sub "$_" }
            if ($code -eq 3010) { Invoke-WslRebootOrFail '启用了新的系统功能（虚拟机平台），需要重启电脑才生效' }
            if ($code -ne 0) {
                $listed2 = $false
                try { $listed2 = ((Wsl-List) -match [regex]::Escape($Dist)) } catch { }
                if (-not $listed2) {
                    $outText = ($out | Out-String)
                    if ($outText -match 'restart|reboot|重启') { Invoke-WslRebootOrFail 'WSL 需要重启电脑后才能继续' }
                    throw "wsl --install 失败（exit $code）"
                }
            }
        }
        Sub '确认发行版可启动（首次会初始化 rootfs，约 1–2 分钟）…'
        if (-not (Test-WslRuns)) {
            $listed3 = $false
            try { $listed3 = ((Wsl-List) -match [regex]::Escape($Dist)) } catch { }
            if ($listed3) { Invoke-WslRebootOrFail 'Ubuntu 已注册但暂时无法启动（多半是系统功能需要重启后才生效）' }
            Invoke-WslRebootOrFail 'Ubuntu 暂时还起不来（WSL 刚启用，通常重启后即可）'
        }
        Ok 'Ubuntu-24.04 可启动'
    }

    Do-Stage 2 'wslconfig' '.wslconfig（内存上限 / mirrored / swap 位置）' {
        $wcPath = Join-Path $env:USERPROFILE '.wslconfig'
        $ramGB = 0
        try { $ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } catch { }
        $memCapGB = 8
        if ($ramGB -ge 13) { $memCapGB = [math]::Min(59, [math]::Max(8, $ramGB - 5)) }
        if ($ramGB -gt 0) { Sub "物理内存 $ramGB GB → WSL 上限 ${memCapGB}GB" }
        $wslDir = Join-Path $script:State.installDir 'WSL'
        New-Item -ItemType Directory -Force -Path $wslDir | Out-Null
        $swap = (Join-Path $wslDir 'swap.vhdx') -replace '\\', '\\'
        $crash = (Join-Path $wslDir 'crashdumps') -replace '\\', '\\'
        $text = ''
        if (Test-Path -LiteralPath $wcPath) { $text = [System.IO.File]::ReadAllText($wcPath) }
        $changed = $false
        $add = @()
        if ($text -notmatch '(?m)^\s*memory\s*=') { $add += "memory=${memCapGB}GB" }
        if ($text -notmatch '(?m)^\s*networkingMode\s*=') { $add += 'networkingMode=mirrored' }
        if ($text -notmatch '(?m)^\s*swapFile\s*=') { $add += "swapFile=$swap" }
        if ($text -notmatch '(?m)^\s*crashDumpFolder\s*=') { $add += "crashDumpFolder=$crash" }
        if ($add.Count -gt 0) {
            if (Test-Path -LiteralPath $wcPath) { Copy-Item -LiteralPath $wcPath -Destination "$wcPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force }
            $block = ($add -join "`n")
            if ($text -match '(?m)^\s*\[wsl2\]\s*$') {
                $text = [regex]::Replace($text, '(?m)^(\s*\[wsl2\]\s*)$', "`$1`n$block", 1)
            } else {
                $text = $text.TrimEnd() + "`n`n[wsl2]`n$block`n"
            }
            [System.IO.File]::WriteAllText($wcPath, $text, [System.Text.UTF8Encoding]::new($false))
            $changed = $true
            Ok "已写入 .wslconfig（备份：$wcPath.bak-*）"
        } else {
            Ok '.wslconfig 里 memory / mirrored / swapFile / crashDumpFolder 都已有，保持不动'
        }
        if ($changed) {
            Sub 'wsl --shutdown 让 .wslconfig 生效…'
            & wsl.exe --shutdown 2>$null
            Start-Sleep -Seconds 4
        }
        & wsl.exe -d $Dist -u root -- echo ok 2>$null | Out-Null
    }

    Do-Stage 3 'vhdx' 'WSL 虚拟盘 → 安装位置' {
        $wslMoveTo = Join-Path $script:State.installDir 'WSL'
        $alreadyThere = (Test-Path (Join-Path $wslMoveTo "$Dist\ext4.vhdx")) -or (Test-Path (Join-Path $wslMoveTo 'ext4.vhdx'))
        if ($alreadyThere) {
            Ok "虚拟盘已在 $wslMoveTo"
        } else {
            Sub "挪动虚拟盘到 $wslMoveTo（先关闭 WSL）…"
            New-Item -ItemType Directory -Path $wslMoveTo -Force | Out-Null
            & wsl.exe --shutdown 2>$null
            Start-Sleep -Seconds 4
            $mv = & wsl.exe --manage $Dist --move $wslMoveTo 2>&1
            $mv | ForEach-Object { Sub "$_" }
            if ($LASTEXITCODE -eq 0) { Ok "虚拟盘已挪到 $wslMoveTo" }
            else { Bad "挪动失败（exit $LASTEXITCODE）—— WSL 版本较老或占用中；模型仍会装进 WSL 默认盘，不影响使用。" }
            & wsl.exe -d $Dist -u root -- echo ok 2>$null | Out-Null
        }
    }

    Do-Stage 4 'files' 'WSL 侧脚本与配置' {
        Ensure-WslSetup
        Invoke-WslStageQuick 'files' '复制脚本与配置'
    }

    Do-Stage 5 'prereqs' '系统依赖与 ROCm 7.2.4（下载约 2–3 GB）' {
        Invoke-WslStage 'prereqs' '系统依赖与 ROCm 7.2.4（下载约 2–3 GB）' '' 90
    }

    Do-Stage 6 'source' 'Radiance v2.9.0 源码与补丁' {
        $bundled = Join-Path $Root 'wsl-opt\radiance-src-v2.9.0.tar.gz'
        if ((Test-Path -LiteralPath $bundled) -and ((Get-Item -LiteralPath $bundled).Length -ge 1MB)) {
            Ok '使用安装包内置的 Radiance 源码包（无需下载）'
        } else {
            $tgz = Join-Path $script:State.downloadDir $SourceTar
            $tarOk = $false
            if (Test-Path -LiteralPath $tgz) {
                if ((Get-Item -LiteralPath $tgz).Length -ge 1MB) {
                    $tgzWsl = Convert-ToWslPath $tgz
                    & wsl.exe -d $Dist -u root -- tar tzf "`"$tgzWsl`"" 2>$null | Out-Null
                    $tarOk = ($LASTEXITCODE -eq 0)
                }
                if (-not $tarOk) { Remove-Item -LiteralPath $tgz -Force -ErrorAction SilentlyContinue; Sub '已有源码包损坏/不完整，重新下载' }
            }
            if (-not $tarOk) {
                Invoke-Download -Urls @('https://codeberg.org/StillDeadcode/radiance/archive/v2.9.0.tar.gz', 'https://codeberg.org/StillDeadcode/radiance/archive/refs/tags/v2.9.0.tar.gz') -Dest $tgz -ExpectedSize 0 -Title 'Radiance v2.9.0 源码包'
            } else { Ok '源码包已下载过且完整，复用' }
        }
        Invoke-WslStageQuick 'source' '解压源码与补丁'
    }

    Do-Stage 7 'modelIq4r' '下载并安装 IQ4R 模型（约 40 GB）' { Install-OneModel $ModelList[0] }
    Do-Stage 8 'modelIq3r' '下载并安装 IQ3R 模型（约 36 GB）' { Install-OneModel $ModelList[1] }

    Do-Stage 9 'build' '编译 Radiance 引擎（约 5–10 分钟）' {
        Invoke-WslStage 'build' '编译 Radiance 引擎（约 5–10 分钟）' '' 90
    }

    Do-Stage 10 'pool' '按显存自适应专家钉扎池' {
        $script:Vmib = Get-VramMiB
        Ensure-WslSetup
        Invoke-WslStageQuick 'pool' '调整专家钉扎池'
    }

    Do-Stage 11 'winScripts' 'Windows 启停脚本' {
        $winSrc = Join-Path $Root 'windows-scripts'
        $winDst = Join-Path $script:State.installDir 'Radiance'
        New-Item -ItemType Directory -Force -Path $winDst | Out-Null
        foreach ($f in (Get-ChildItem -LiteralPath $winSrc -File)) {
            $dst = Join-Path $winDst $f.Name
            if ($f.Extension -eq '.cmd') {
                $content = [System.IO.File]::ReadAllText($f.FullName)
                $content = $content.Replace('%USERPROFILE%\Radiance', $winDst)
                [System.IO.File]::WriteAllText($dst, $content, [System.Text.UTF8Encoding]::new($false))
            } else {
                Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
            }
        }
        Ok "启停脚本 → $winDst"
    }

    Do-Stage 12 'plugin' 'DSH 调试台插件：qwen4-console' { Ok '插件已通过 DSH 插件管理安装，跳过复制与接入' }
    Do-Stage 13 'provider' '把两个模型接入 DSH' { Install-Provider }
    Do-Stage 14 'verify' '启动 Radiance 并验证' { Start-AndVerify }
}
catch {
    Log ''
    Log "  ✗ 安装中断：$_" 'Red'
    Log '    已完成的步骤都记在 安装状态.json；网络/环境恢复后重新双击 开始安装.bat 会自动接着装。' 'Yellow'
    Log "    日志：$LogFile" 'DarkGray'
    Save-State
    Log ''
    Read-Host '  按回车退出'
    exit 1
}

Log ''
Log '================================================================' 'White'
Log '  全部完成！接下来：' 'White'
Log '  1. 打开（或重开）DSH → 左侧边栏雷达图标 =「Qwen4 调试台」' 'White'
Log '  2. 模型下拉里出现 Qwen4 IQ4R / IQ3R Uncensored（默认 IQ4R）' 'White'
Log "  3. 启停脚本在：$(Join-Path $script:State.installDir 'Radiance')" 'White'
Log '  4. 启动 WSL / 启动 Radiance 都只拉起服务，模型在调试台点「加载此模型」才加载' 'White'
Log "  5. 下载目录里的模型临时文件已自动清理，只留了安装好的副本（在 WSL 盘里）" 'White'
Log "  6. 日志：$LogFile" 'White'
Log '================================================================' 'White'
Log ''
Read-Host '  按回车关闭'
