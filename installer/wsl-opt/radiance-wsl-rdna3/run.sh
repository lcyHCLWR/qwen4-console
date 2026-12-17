#!/usr/bin/env bash
# run.sh —— 起/停/探服务
#
#   ./run.sh                       # 前台起服务（默认 /opt/qwen4-iq3r-1m-df2.yaml）
#   CONFIG=/opt/qwen4-mx32-1m-df2.yaml ./run.sh
#   ./run.sh -d                    # 后台起，返回即走（1 秒）
#   ./run.sh --stop                # 快速停（进游戏前腾显卡）
#   ./run.sh --stop-graceful       # 优雅停（写了 prefix-cache-save 必须用这个）
#   ./run.sh --probe               # 起→等就绪→停，只验证能不能起
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CONFIG=${CONFIG:-/opt/qwen4-iq3r-1m-df2.yaml}
BASE=${BASE:-http://127.0.0.1:8000}

case "${1:-}" in
    --stop)
        exec /opt/stop-radiance.sh ;;
    --stop-graceful)
        exec /opt/stop-radiance-graceful.sh ;;
    -d)
        [ -f "$CONFIG" ] || { echo "配置不存在：$CONFIG" >&2; exit 1; }
        RADIANCE_CONFIG="$CONFIG" /opt/start-radiance-bg.sh ;;
    --probe)
        [ -f "$CONFIG" ] || { echo "配置不存在：$CONFIG" >&2; exit 1; }
        RADIANCE_CONFIG="$CONFIG" /opt/start-radiance-bg.sh || exit 1
        for i in $(seq 1 120); do
            if curl -s -m 3 -o /dev/null "$BASE/v1/models"; then
                echo "probe: OK after ${i}0..s"; break
            fi
            sleep 2
            [ "$i" = 120 ] && { echo "probe: TIMEOUT" >&2; exit 1; }
        done
        /opt/stop-radiance-graceful.sh ;;
    "")
        [ -f "$CONFIG" ] || { echo "配置不存在：$CONFIG" >&2; exit 1; }
        RADIANCE_CONFIG="$CONFIG" /opt/run-radiance.sh ;;
    *)
        echo "run.sh: 未知参数 $1（见文件头用法）" >&2; exit 2 ;;
esac
