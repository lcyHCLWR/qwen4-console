#!/usr/bin/env bash
# build.sh —— 一条命令：前置 + 源码 + 补丁 + 编译 + 安装起停脚本
#
#   ./build.sh                 # 全流程（默认 IQ3R）
#   MODEL=iq4r ./build.sh      # 换 IQ4R
#   ./build.sh --skip-prereqs  # 跳过 ROCm/librocdxg（已装好时）
#   ./build.sh --check         # 只体检，不编译
#
# 环境变量与 scripts/prepare.sh、scripts/deploy.sh 相同。
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE" || exit 1

SKIP=0; CHECK=0
for a in "$@"; do
    case "$a" in
        --skip-prereqs) SKIP=1 ;;
        --check)        CHECK=1 ;;
        *) echo "build.sh: 未知参数 $a" >&2; exit 2 ;;
    esac
done

if [ "$CHECK" = 1 ]; then
    exec bash scripts/deploy.sh check
fi

[ "$SKIP" = 1 ] && export SKIP_PREREQS=1

bash scripts/prepare.sh || exit 1
RAD_SRC=${RAD_SRC:-/opt/radiance29}
RAD_PATCHES=${RAD_PATCHES:-/opt/radiance-patches}
bash scripts/deploy.sh all || exit 1

echo
echo "== 安装起停脚本到 /opt =="
for s in run-radiance.sh start-radiance-bg.sh stop-radiance.sh stop-radiance-graceful.sh; do
    sudo cp -f "scripts/$s" "/opt/$s" && sudo chmod +x "/opt/$s" && echo "   ok /opt/$s"
done

echo
echo "== 完成 =="
echo "   下一步：cp configs/qwen4-iq3r-1m-df2.yaml /opt/ && ./run.sh"
