#!/usr/bin/env bash
# radiance-prepare.sh —— 一键准备 Radiance 的运行环境与文件
#
#   ./radiance-prepare.sh              # 全部：前置检查/安装 + 源码 + 补丁 + 模型
#   ./radiance-prepare.sh prereqs      # 只做前置（WSL 检查、ROCm、librocdxg）
#   ./radiance-prepare.sh fetch        # 只做源码 + 补丁 + 模型
#
# 环境变量（都有默认值）：
#   MODEL        df2|mx28|iq3r|iq4r|none   默认 df2（DFlash2 草稿头，最快）；mx28 是 16 GB 特调
#   RAD_SRC      源码目录         /opt/radiance29
#   RAD_PATCHES  补丁目录         /opt/radiance-patches
#   MODELS_DIR   模型目录         /opt/models
#   DEBS_DIR     本地 deb 目录     /opt/debs（放 rocdxg-roct_*.deb）
#   HF_ENDPOINT  模型镜像         https://hf-mirror.com
#   VER          源码版本         v2.9.0
#   ROCM_VER     ROCm 版本        7.2.4
#   SKIP_PREREQS 1 = 跳过 ROCm/librocdxg 安装
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
MODEL=${MODEL:-df2}
RAD_SRC=${RAD_SRC:-/opt/radiance29}
RAD_PATCHES=${RAD_PATCHES:-/opt/radiance-patches}
MODELS_DIR=${MODELS_DIR:-/opt/models}
DEBS_DIR=${DEBS_DIR:-/opt/debs}
HF_ENDPOINT=${HF_ENDPOINT:-https://hf-mirror.com}
VER=${VER:-v2.9.0}
ROCM_VER=${ROCM_VER:-7.2.4}
ROCDXG_VER=${ROCDXG_VER:-1.2.2}
ROCDXG_SHA256=${ROCDXG_SHA256:-28ded1254811192ebace1f76c0227580184af7b27ab2475fb9728295a702d541}
SKIP_PREREQS=${SKIP_PREREQS:-0}
[ "$(id -u)" = 0 ] && SUDO="" || SUDO="sudo"

say()  { printf '\033[1m== %s\033[0m\n' "$*"; }
ok()   { printf '   \033[32mok\033[0m   %s\n' "$*"; }
skip() { printf '   \033[36mskip\033[0m %s\n' "$*"; }
warn() { printf '   \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '   \033[31mFAIL\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- 前置
prereqs() {
    say "前置 1/3：WSL 与 DXG"
    if [ -e /dev/dxg ]; then
        ok "/dev/dxg 存在"
    else
        warn "/dev/dxg 不存在 —— 这是 Windows 侧的问题，WSL 里装不了："
        echo "         Windows 里跑 wsl --install -d Ubuntu-24.04，并确认 .wslconfig 的 memory/swap/crashDump 已改好"
    fi
    if [ -e /sys/class/kfd ]; then
        ok "/sys/class/kfd 存在（非纯 DXG 路径）"
    else
        ok "无 /sys/class/kfd（纯 DXG，需要下面两处源码改动，deploy.sh 会做）"
    fi

    say "前置 2/3：ROCm $ROCM_VER"
    if [ "$SKIP_PREREQS" = "1" ]; then
        skip "SKIP_PREREQS=1"
    elif [ -x /opt/rocm/bin/rocminfo ]; then
        skip "ROCm 已装（$(dpkg -s rocm-core 2>/dev/null | awk '/^Version:/{print $2}')）"
    else
        curl -fsSL https://repo.radeon.com/rocm/rocm.gpg.key \
            | $SUDO gpg --dearmor -o /etc/apt/keyrings/rocm.gpg || die "ROCm key 下载失败"
        echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/rocm.gpg] https://repo.radeon.com/rocm/apt/${ROCM_VER} noble main" \
            | $SUDO tee /etc/apt/sources.list.d/rocm.list >/dev/null
        $SUDO apt-get update -qq || die "apt update 失败"
        $SUDO apt-get install -y rocm-core rocminfo rocm-hip-runtime rocm-language-runtime rocm-llvm \
            || die "ROCm 安装失败"
        ok "ROCm 装好"
    fi
    # 不要用 `rocminfo | grep -q`：grep 提前退出会让 rocminfo 吃 SIGPIPE，pipefail 下误判失败
    local hsa=""
    [ -x /opt/rocm/bin/rocminfo ] && hsa=$(HSA_ENABLE_DXG_DETECTION=1 /opt/rocm/bin/rocminfo 2>/dev/null || true)
    if printf '%s' "$hsa" | grep -q gfx1100; then
        ok "rocminfo 看到 gfx1100"
    else
        warn "rocminfo 没看到 gfx1100（驱动或 librocdxg 未就绪时会这样）"
    fi

    say "前置 3/3：librocdxg（DXG 桥，rocdxg-roct）"
    if [ "$SKIP_PREREQS" = "1" ]; then
        skip "SKIP_PREREQS=1"
    elif dpkg -s rocdxg-roct >/dev/null 2>&1; then
        skip "rocdxg-roct 已装（$(dpkg -s rocdxg-roct | awk '/^Version:/{print $2}')）"
    else
        mkdir -p "$DEBS_DIR"
        local deb="$DEBS_DIR/rocdxg-roct_${ROCDXG_VER}_amd64.deb"
        if [ ! -s "$deb" ]; then
            # github.com 在国内/WSL 里常不可达，先试直连再走 ghfast 镜像
            for base in "https://github.com" "https://ghfast.top/https://github.com"; do
                local url="$base/ROCm/librocdxg/releases/download/v${ROCDXG_VER}/rocdxg-roct_${ROCDXG_VER}_amd64.deb"
                [ -s "$deb.part" ] && rm -f "$deb.part"
                if curl -sL -m 300 -o "$deb.part" "$url" 2>/dev/null && [ -s "$deb.part" ]; then
                    local got; got=$(sha256sum "$deb.part" | awk '{print $1}')
                    if [ "$got" = "$ROCDXG_SHA256" ]; then
                        mv "$deb.part" "$deb"; ok "下载 $(basename "$deb")（$base）"; break
                    else
                        warn "$base 的文件 sha256 不符（$got），换下一个源"; rm -f "$deb.part"
                    fi
                else
                    rm -f "$deb.part"
                fi
            done
        else
            skip "$(basename "$deb") 已存在"
        fi
        if [ -s "$deb" ]; then
            $SUDO apt-get install -y "$deb" || die "安装 $deb 失败"
            ok "rocdxg-roct 装好"
        else
            warn "没拿到 rocdxg-roct：把 rocdxg-roct_${ROCDXG_VER}_amd64.deb 放进 $DEBS_DIR 后重跑"
            warn "它是 DXG 桥，缺了 rocminfo 看不到卡；不要用系统 libhsakmt 软链替代"
        fi
    fi
}

# ---------------------------------------------------------------- 源码 / 补丁
fetch_source() {
    say "源码 $VER → $RAD_SRC"
    if [ -f "$RAD_SRC/CMakeLists.txt" ]; then
        skip "$RAD_SRC 已存在"
    else
        tmp=$(mktemp -d)
        curl -Ls -o "$tmp/radiance.tar.gz" "https://codeberg.org/StillDeadcode/radiance/archive/${VER}.tar.gz" \
            || die "源码下载失败（可手动下载后解压到 $RAD_SRC）"
        mkdir -p "$RAD_SRC"
        tar xf "$tmp/radiance.tar.gz" -C "$RAD_SRC" --strip-components=1 || die "解压失败"
        rm -rf "$tmp"
        ok "解压到 $RAD_SRC"
    fi

    say "补丁 → $RAD_PATCHES"
    mkdir -p "$RAD_PATCHES"
    local src=""
    for cand in "${RAD_PATCH_SRC:-}" "$HERE/patches" "$HERE/../patches" "$HERE/radiance-wsl-rdna3/patches"; do
        [ -n "$cand" ] && compgen -G "$cand/000*.patch" >/dev/null && { src=$cand; break; }
    done
    if [ -n "$src" ]; then
        cp -f "$src"/000*.patch "$RAD_PATCHES"/
        ok "$(ls "$RAD_PATCHES"/*.patch | wc -l) 个补丁（来自 $src）"
    else
        warn "没找到 patches/，补丁请手动放进 $RAD_PATCHES"
    fi
}

# ---------------------------------------------------------------- 模型
fetch_model() {
    [ "$MODEL" = "none" ] && { say "模型：跳过（MODEL=none）"; return; }
    local repo file size
    case "$MODEL" in
        df2)  repo="davetha/Qwen4-35B-A3B-Radiance-IQ3R-V4-DFlash2"; file="qwen4-35b-a3b-iq3r-v4-df2.rad"; size=39569195008 ;;
        mx28) repo="davetha/Qwen4-35B-A3B-Radiance-MX2.8-DFlash2"; file="qwen4-35b-a3b-mx28-df2.rad"; size=37857918976 ;;
        iq3r) repo="rkcth/Qwen4-35B-A3B-Radiance-IQ3R-v4";  file="qwen4-35b-a3b-iq3r-v4.rad"; size=39362695184 ;;
        iq4r) repo="davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4"; file="qwen4-35b-a3b-iq4r-v4.rad"; size=42733756416 ;;
        *)    die "MODEL 只能是 df2 / mx28 / iq3r / iq4r / none，当前 '$MODEL'" ;;
    esac
    say "模型 $MODEL → $MODELS_DIR/$file"
    mkdir -p "$MODELS_DIR"
    local out="$MODELS_DIR/$file"
    if [ -f "$out" ] && [ "$(stat -c%s "$out")" = "$size" ]; then
        skip "已完整（$size 字节）"; return
    fi
    local url="$HF_ENDPOINT/$repo/resolve/main/$file"
    if command -v wget >/dev/null; then
        if [ -t 2 ]; then wget -c --show-progress "$url" -O "$out" || warn "未完成，重跑可续传"
        else             wget -q -c "$url" -O "$out" || warn "未完成，重跑可续传"; fi
    else
        curl -L -C - -s -o "$out" "$url" || warn "未完成，重跑可续传"
    fi
    [ "$(stat -c%s "$out" 2>/dev/null || echo 0)" = "$size" ] && ok "$file" || warn "大小不符（期望 $size）"
}

case "${1:-all}" in
    prereqs) prereqs ;;
    fetch)   fetch_source; fetch_model ;;
    all)     prereqs; fetch_source; fetch_model ;;
    *)       echo "用法: $0 [all|prereqs|fetch]" >&2; exit 2 ;;
esac

say "完成"
echo "   源码   $RAD_SRC"
echo "   补丁   $RAD_PATCHES"
[ "$MODEL" != "none" ] && echo "   模型   $MODELS_DIR"
echo
echo "   下一步：RAD_SRC=$RAD_SRC RAD_PATCHES=$RAD_PATCHES bash radiance-deploy.sh all"
