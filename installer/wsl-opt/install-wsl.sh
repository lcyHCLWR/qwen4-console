#!/usr/bin/env bash
# Qwen4 一键安装 · WSL 侧助手（由 Windows 侧 install.ps1 调用）
#
#   bash /opt/qwen4-setup/install-wsl.sh <stage> [arg]
#     files     把脚本 / 配置 / 补丁 / deb 复制进 /opt
#     prereqs   安装编译依赖、ROCm 7.2.4、rocdxg（apt，联网下载）
#     source    解压 Radiance v2.9.0 源码 + 补丁
#     build     打补丁 + 源码改动 + 编译 Radiance
#     model <f> 把下载目录里的模型复制进 /opt/models（带进度）
#     pool      按显存自适应专家钉扎池
#
# 参数来自 /opt/qwen4-setup/config.env：DL_WSL（下载目录的 WSL 路径）、PKG_WSL（安装 payload 的 WSL 路径）、VMIB
set -uo pipefail
[ -f /opt/qwen4-setup/config.env ] && . /opt/qwen4-setup/config.env
DL=${DL_WSL:-}
PKG=${PKG_WSL:-}
STAGE=${1:-}
ARG=${2:-}

say()  { printf '\033[1m== %s\033[0m\n' "$*"; }
ok()   { printf '   \033[32mok\033[0m   %s\n' "$*"; }
warn() { printf '   \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '   \033[31mFAIL\033[0m %s\n' "$*" >&2; exit 1; }

# 监测 + 自动换源：Ubuntu apt 官方源不通时换国内镜像（清华/阿里/中科大）
apt_update_retry() {
  local i
  for i in 1 2; do
    apt-get -o Acquire::Retries=3 update -qq && return 0
    sleep 3
  done
  return 1
}
use_ubuntu_mirror() {
  local mirror="$1" f
  for f in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do
    [ -f "$f" ] || continue
    [ -f "$f.bak-qwen4" ] || cp "$f" "$f.bak-qwen4"
    sed -i -E "s#(https?)://(archive|security)\.ubuntu\.com/ubuntu#$mirror#g; s#https://mirrors\.(tuna\.tsinghua\.edu\.cn|aliyun\.com|ustc\.edu\.cn)/ubuntu#$mirror#g" "$f"
  done
}
apt_update_with_fallback() {
  if apt_update_retry; then return 0; fi
  say "Ubuntu 官方源不通，自动换国内镜像重试…"
  local m
  for m in https://mirrors.tuna.tsinghua.edu.cn/ubuntu https://mirrors.aliyun.com/ubuntu https://mirrors.ustc.edu.cn/ubuntu; do
    echo "   尝试：$m"
    use_ubuntu_mirror "$m"
    if apt_update_retry; then echo "   已切换到：$m"; return 0; fi
  done
  return 1
}

stage_files() {
  [ -n "$PKG" ] || die "config.env 里没有 PKG_WSL"
  local S="$PKG/wsl-opt"
  [ -d "$S" ] || die "找不到 payload 目录：$S"
  mkdir -p /opt/logs /opt/debs /opt/radiance-patches /opt/models /opt/radiance-ckpt-iq4r
  local f
  for f in run-radiance.sh start-radiance-bg.sh stop-radiance-graceful.sh stop-radiance.sh tune-pool.sh; do
    cp -f "$S/$f" "/opt/$f" || die "复制 $f 失败"
    chmod +x "/opt/$f"
  done
  cp -f "$S/qwen4-uncensored-iq4r.yaml" "$S/qwen4-uncensored-iq3r-df2.yaml" /opt/ || die "复制 yaml 失败"
  cp -f "$S/debs/"*.deb /opt/debs/ 2>/dev/null || true
  rm -rf /opt/radiance-wsl-rdna3
  cp -r "$S/radiance-wsl-rdna3" /opt/radiance-wsl-rdna3 || die "复制 radiance-wsl-rdna3 失败"
  rm -rf /opt/radiance-wsl-rdna3/.git
  chmod +x /opt/radiance-wsl-rdna3/scripts/*.sh /opt/radiance-wsl-rdna3/*.sh 2>/dev/null || true
  ok "脚本 / 配置 / 补丁 / deb 已就位"
}

stage_prereqs() {
  export DEBIAN_FRONTEND=noninteractive
  say "基础工具与编译依赖（apt）"
  apt_update_with_fallback || die "apt 更新失败：官方源和清华/阿里/中科大镜像都不通（检查网络 / DNS）"
  apt-get install -y -qq --no-install-recommends \
      ca-certificates curl wget git python3 gnupg cmake ninja-build build-essential patch \
      pkg-config libavformat-dev libavcodec-dev libavutil-dev libswscale-dev libswresample-dev \
      libwebp-dev libdav1d-dev libopenh264-dev \
    || die "编译依赖安装失败"
  ok "编译依赖就绪"

  if [ ! -x /opt/rocm/bin/rocminfo ] || [ ! -f /opt/rocm/include/hip/hip_runtime.h ]; then
    say "ROCm 7.2.4（官方源，约 2–3 GB，请稍候）"
    mkdir -p /etc/apt/keyrings
    if [ ! -s /etc/apt/keyrings/rocm.gpg ]; then
      local keyok=0
      local i
      for i in 1 2 3; do
        if curl -fsSL --retry 3 --retry-delay 2 https://repo.radeon.com/rocm/rocm.gpg.key | gpg --dearmor -o /etc/apt/keyrings/rocm.gpg; then keyok=1; break; fi
        sleep 3
      done
      [ "$keyok" = 1 ] || die "ROCm gpg key 下载失败（repo.radeon.com 不通）"
    fi
    echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/rocm.gpg] https://repo.radeon.com/rocm/apt/7.2.4 noble main" \
      > /etc/apt/sources.list.d/rocm.list
    # Ubuntu(noble) 自带的 rocminfo 版本号更高（5.7.1），apt 会选它，与 ROCm 7.2.4 的依赖冲突。
    # 钉住 repo.radeon.com 优先，保证解析到 AMD 的 rocminfo。
    cat > /etc/apt/preferences.d/rocm-pin <<'EOF'
Package: *
Pin: origin repo.radeon.com
Pin-Priority: 600
EOF
    apt_update_with_fallback || die "apt update（ROCm 源）失败：repo.radeon.com 不通"
    apt-get -o Acquire::Retries=3 install -y rocm-core rocminfo rocm-hip-runtime rocm-language-runtime rocm-llvm hip-dev \
      || die "ROCm 安装失败（重跑会接着装）"
    ok "ROCm 7.2.4 安装完成（含 hip-dev 头文件）"
  else
    ok "ROCm 已安装，跳过"
  fi
  [ -e /opt/rocm ] || ln -sfn /etc/alternatives/rocm /opt/rocm 2>/dev/null || ln -sfn /opt/rocm-7.2.4 /opt/rocm

  if ! dpkg -s rocdxg-roct >/dev/null 2>&1; then
    say "librocdxg（DXG 桥）"
    apt-get install -y /opt/debs/rocdxg-roct_1.2.2_amd64.deb || die "rocdxg-roct 安装失败"
    ok "rocdxg-roct 已安装"
  else
    ok "rocdxg-roct 已安装，跳过"
  fi

  if [ ! -e /dev/dxg ]; then
    warn "/dev/dxg 不存在：Windows 侧的 WSL / 显卡驱动可能没就绪（继续安装，稍后可重跑）"
  fi
  ok "prereqs 完成"
}

stage_source() {
  local tgz="$DL/radiance-v2.9.0.tar.gz"
  if [ ! -s "$tgz" ] && [ -n "$PKG" ] && [ -s "$PKG/wsl-opt/radiance-src-v2.9.0.tar.gz" ]; then
    tgz="$PKG/wsl-opt/radiance-src-v2.9.0.tar.gz"
    ok "使用安装包内置的源码包（$tgz）"
  fi
  [ -s "$tgz" ] || die "找不到源码包：$tgz（重新运行会尝试下载）"
  if [ ! -f /opt/radiance29/CMakeLists.txt ]; then
    say "解压 Radiance v2.9.0 源码 → /opt/radiance29"
    rm -rf /opt/radiance29
    mkdir -p /opt/radiance29
    tar xzf "$tgz" -C /opt/radiance29 --strip-components=1 || { rm -f "$tgz"; die "解压失败（源码包已删除，重新运行会自动重下）"; }
  else
    ok "源码已在 /opt/radiance29"
  fi
  mkdir -p /opt/radiance-patches
  cp -f /opt/radiance-wsl-rdna3/patches/000*.patch /opt/radiance-patches/ || die "复制补丁失败"
  ok "补丁已就绪"
}

stage_build() {
  [ -f /opt/radiance29/CMakeLists.txt ] || die "没有源码，先跑 source 阶段"
  [ -x /opt/rocm/bin/amdclang++ ] || die "没有 ROCm（先跑 prereqs 阶段）"
  if [ -x /opt/radiance29/build-clang/bin/radiance ]; then
    ok "radiance 已编译，跳过"
    return 0
  fi
  local arch
  arch=$(HSA_ENABLE_DXG_DETECTION=1 /opt/rocm/bin/rocminfo 2>/dev/null | grep -oE 'gfx[0-9a-z]+' | head -1 || true)
  [ -z "${arch:-}" ] && arch=gfx1100
  say "编译 Radiance（GPU 目标 $arch，并行 $(nproc)，约 5–10 分钟）"
  # ROCm 7 把 hipcc 移除了，CMake 仍要找它：先放一个桩（deploy.sh 也会做，这里避免依赖 sudo）
  if [ ! -x /usr/local/bin/hipcc ]; then
    cat >/usr/local/bin/hipcc <<'HIPCC_EOF'
#!/bin/sh
if [ "$1" = "--version" ] || [ "$1" = "-v" ]; then echo "HIP version: 7.2.4"; exit 0; fi
exec /opt/rocm/bin/amdclang++ "$@"
HIPCC_EOF
    chmod 755 /usr/local/bin/hipcc
  fi
  export RAD_SRC=/opt/radiance29 RAD_PATCHES=/opt/radiance-patches RAD_GPU="$arch" JOBS
  JOBS=${JOBS:-$(nproc)}
  export JOBS
  if ! bash /opt/radiance-wsl-rdna3/scripts/deploy.sh all; then
    echo "--- /tmp/rad-cmake.out (tail) ---"; tail -20 /tmp/rad-cmake.out 2>/dev/null
    echo "--- /tmp/rad-build.out (tail) ---"; tail -40 /tmp/rad-build.out 2>/dev/null
    die "Radiance 编译失败"
  fi
  [ -x /opt/radiance29/build-clang/bin/radiance ] || die "编译完成但没有 bin/radiance"
  ok "radiance 编译完成"
}

stage_model() {
  local f="$1"
  [ -n "$f" ] || die "缺少模型文件名"
  [ -n "$DL" ] || die "config.env 里没有 DL_WSL"
  local src="$DL/models/$f"
  [ -s "$src" ] || die "下载文件不存在：$src"
  local want
  want=$(stat -c %s "$src")
  if [ -f "/opt/models/$f" ] && [ "$(stat -c %s "/opt/models/$f")" = "$want" ]; then
    ok "模型已在 /opt/models（$((want/1048576)) MiB）"
    return 0
  fi
  mkdir -p /opt/models
  rm -f "/opt/models/$f.part"
  say "复制模型进 WSL：$f（$((want/1048576)) MiB）"
  cp --reflink=auto "$src" "/opt/models/$f.part" &
  local pid=$!
  local last=-1
  while kill -0 "$pid" 2>/dev/null; do
    sleep 5
    local sz
    sz=$(stat -c %s "/opt/models/$f.part" 2>/dev/null || echo 0)
    local pct=$(( sz * 100 / want ))
    if [ "$pct" -ne "$last" ]; then
      last=$pct
      echo "   copy $((sz/1048576)) / $((want/1048576)) MiB  ($pct%)"
    fi
  done
  wait "$pid" || die "复制失败"
  mv -f "/opt/models/$f.part" "/opt/models/$f" || die "改名失败"
  [ "$(stat -c %s "/opt/models/$f")" = "$want" ] || die "复制后大小不符"
  ok "模型已就位：/opt/models/$f"
}

stage_pool() {
  if [ "${VMIB:-0}" -gt 0 ] 2>/dev/null; then
    VMIB_OVERRIDE="$VMIB" bash /opt/tune-pool.sh
  else
    bash /opt/tune-pool.sh
  fi
  ok "专家钉扎池已按显存调好"
}

case "$STAGE" in
  files)   stage_files ;;
  prereqs) stage_prereqs ;;
  source)  stage_source ;;
  build)   stage_build ;;
  model)   stage_model "$ARG" ;;
  pool)    stage_pool ;;
  *)       echo "未知阶段：$STAGE" >&2; exit 2 ;;
esac
