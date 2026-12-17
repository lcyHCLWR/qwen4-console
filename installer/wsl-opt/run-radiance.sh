#!/bin/bash
# 前台包装：启动引擎、等监听、发一个 1 token 预热、然后 wait。
# 由 start-radiance-bg.sh 用 setsid 拉起；不要直接手动跑（除非调试）。
# 单实例锁在这里独占：/run/radiance.lock
set -u
ulimit -l unlimited || exit 1
exec 9>/run/radiance.lock
flock -n 9 || { echo "radiance already running"; exit 1; }
RAD_SRC=${RAD_SRC:-/opt/radiance29}
cd "$RAD_SRC"
# Do NOT export RADIANCE_NO_PRELOAD: it turns module loading lazy, and on WSL2/DXG a module
# first loaded under a running kernel hangs the queue (docs/TROUBLESHOOT.md #31). The startup
# preload (aql_preload_modules) is now safe: 3955 kernels in 244 ms on the 2.9.0 build.
unset RADIANCE_NO_PRELOAD 2>/dev/null || true
export HSA_ENABLE_DXG_DETECTION=1 RADIANCE_DXG=1
export RADIANCE_HOME="$RAD_SRC/build-clang/radiance_home"
LOG=/opt/logs/radiance.log
: > "$LOG"
CFG=${RADIANCE_CONFIG:-/opt/qwen4-iq3r-df2.yaml}
./build-clang/bin/radiance --config "$CFG" >>"$LOG" 2>&1 &
PID=$!
trap 'kill -TERM $PID 2>/dev/null' INT TERM

# 1) HTTP ready, up to 180 s
for i in $(seq 1 180); do
  if curl -s -m 2 http://127.0.0.1:8000/v1/models >/dev/null 2>&1; then break; fi
  kill -0 $PID 2>/dev/null || { echo "radiance failed to start, see $LOG"; exit 1; }
  sleep 1
done

# 2) Which model does this config serve?
MODEL=$(curl -s -m 5 http://127.0.0.1:8000/v1/models |
  python3 -c "import json,sys; print(json.load(sys.stdin)['data'][0]['id'])" 2>/dev/null)
[ -z "$MODEL" ] && MODEL=qwen4-iq3r

# 3) Warm-up with 3 tries. 4xx means the engine is alive (bad request) so stop then; a
# dead process stops the loop immediately. RAD_SKIP_WARMUP=1 (the debug console's
# "启动 Radiance") skips it: the yamls carry preload: false, and the warm-up request
# would otherwise load the model right away — loading is a manual step instead.
if [ "${RAD_SKIP_WARMUP:-0}" = "1" ]; then
  echo "radiance warm-up skipped (RAD_SKIP_WARMUP=1); the model loads when a request first names it"
else
  # 3) Warm-up with 3 tries. 4xx means the engine is alive (bad request) so stop then;
  #    a dead process stops the loop immediately so the lock is released.
  warm=0
  attempt=0
  for attempt in 1 2 3; do
    kill -0 $PID 2>/dev/null || { echo "radiance died during warm-up, see $LOG"; exit 1; }
    out=$(curl -s -m 600 -o /dev/null -w '%{http_code}' \
      http://127.0.0.1:8000/v1/completions -H 'Content-Type: application/json' \
      -d "{\"model\":\"$MODEL\",\"prompt\":\"hi\",\"max_tokens\":1,\"temperature\":0}")
    case "$out" in
      200) warm=1; break ;;
      4??) warm=2; break ;;
    esac
    echo "warm-up attempt $attempt for $MODEL -> http $out"
    sleep 5
  done
  echo "radiance warm-up ${warm} (model ${MODEL}, attempt ${attempt})"
fi
kill -0 $PID 2>/dev/null || { echo "radiance died, see $LOG"; exit 1; }
echo "radiance ready (pid $PID), log $LOG"
wait $PID
