#!/usr/bin/env bash
# verify.sh —— 端到端验收：起服务 → 断言模型/能力 → 发文本 → （可选）发图。
# 用法：
#   bash scripts/verify.sh                                  # 用默认配置
#   CONFIG=/opt/qwen4-iq3r-1m-df2.yaml bash scripts/verify.sh   # 指定配置
#   IMAGE=/path/to.png bash scripts/verify.sh               # 额外验证视觉
# 退出码 0 = 全过。

set -u
CONFIG=${CONFIG:-/opt/qwen4-iq3r-1m-df2.yaml}
BASE=${BASE:-http://127.0.0.1:8000}
START=${START:-/opt/start-radiance-bg.sh}
IMAGE=${IMAGE:-}
TIMEOUT=${TIMEOUT:-300}

say() { printf '%s\n' "$*"; }
fail() { say "[FAIL] $*"; exit 1; }

say "== verify: config=$CONFIG base=$BASE"
[ -f "$CONFIG" ] || fail "配置不存在：$CONFIG"
[ -x "$START" ]  || fail "启动脚本不存在：$START（见 DEPLOY §6）"

# 1) 起服务
RADIANCE_CONFIG="$CONFIG" "$START" || fail "启动脚本返回非零（看 /opt/logs/radiance-plugin.log）"

# 2) 等就绪
t0=$(date +%s)
code=000
while :; do
  code=$(curl -s -m 3 -o /tmp/verify-models.json -w '%{http_code}' "$BASE/v1/models" || echo 000)
  [ "$code" = "200" ] && break
  if [ $(( $(date +%s) - t0 )) -ge "$TIMEOUT" ]; then
    say "最后 5 行引擎日志："; tail -5 /opt/logs/radiance.log 2>/dev/null
    fail "等 $TIMEOUT s 仍未就绪（http=$code）"
  fi
  sleep 5
done
say "[PASS] 就绪，用时 $(( $(date +%s) - t0 )) s"

# 3) 断言模型与能力
model=$(python3 -c "import json;d=json.load(open('/tmp/verify-models.json'));m=d['data'][0];print(m['id'])" 2>/dev/null)
maxlen=$(python3 -c "import json;d=json.load(open('/tmp/verify-models.json'));m=d['data'][0];print(m['max_model_len'])" 2>/dev/null)
img=$(python3 -c "import json;d=json.load(open('/tmp/verify-models.json'));m=d['data'][0];print(m['capabilities']['image'])" 2>/dev/null)
say "[PASS] model=$model max_model_len=$maxlen image=$img"
[ -n "$model" ] || fail "读不到模型 id"

# 4) 文本：1 token 必须 200
tc=$(curl -s -m 120 -o /dev/null -w '%{http_code}' "$BASE/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d "{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"max_tokens\":1,\"temperature\":0}")
[ "$tc" = "200" ] || fail "文本请求 http=$tc"
say "[PASS] 文本 1 token"

# 5) 视觉（可选）
if [ -n "$IMAGE" ]; then
  [ -f "$IMAGE" ] || fail "图片不存在：$IMAGE"
  command -v python3 >/dev/null || fail "需要 python3 做 base64"
  say "== 视觉测试：$IMAGE"
  python3 - "$model" "$IMAGE" <<'PY'
import base64, json, sys, urllib.request
model, img = sys.argv[1], sys.argv[2]
b64 = base64.b64encode(open(img, 'rb').read()).decode()
payload = {"model": model, "max_tokens": 120, "temperature": 0, "messages": [{"role": "user", "content": [
    {"type": "text", "text": "Describe this image in one sentence."},
    {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64}}]}]}
req = urllib.request.Request("http://127.0.0.1:8000/v1/chat/completions",
                             data=json.dumps(payload).encode(),
                             headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=240) as r:
    b = json.loads(r.read().decode())
m = b["choices"][0]["message"]
print("[PASS] 视觉回答：", ((m.get("content") or "") + " " + (m.get("reasoning_content") or ""))[:200].replace("\n", " "))
PY
  [ $? -eq 0 ] || fail "视觉请求失败"
fi

say "== 全部通过 =="
