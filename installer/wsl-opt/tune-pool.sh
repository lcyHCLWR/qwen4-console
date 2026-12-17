#!/bin/bash
# 专家钉扎池按显存自适应（install.ps1 调用；调试台字段同口径）：
# 显存装得下（模型 + KV + 2G 余量）→ 钉扎池 0；装不下 → 池 = 差额，封顶默认值。
# 读不到显存 → 保持 yaml 原值（NEED - 0 超封顶 → 封顶值）。
# 显存来源优先级：VMIB_OVERRIDE（install.ps1 从 Windows 注册表 qwMemorySize 传入）
# → sysfs mem_info_vram_total → 0（= 保持默认封顶）
if [ -n "${VMIB_OVERRIDE:-}" ]; then
  VMIB=$VMIB_OVERRIDE
else
  for c in /sys/class/drm/card*/device/mem_info_vram_total; do
    [ -r "$c" ] && { VMIB=$(( $(cat "$c") / 1048576 )); break; }
  done
fi
VMIB=${VMIB:-0}
tune() { # $1=cfg $2=model-rad $3=context-tokens $4=kib-per-token-x10 $5=default-pool
  MB=$(( $(stat -c %s "$2" 2>/dev/null || echo 0) / 1048576 ))
  KV=$(( $3 * $4 / 10 / 1024 ))
  NEED=$(( MB + KV + 2048 ))
  POOL=$(( NEED - VMIB ))
  [ $POOL -lt 0 ] && POOL=0
  [ $POOL -gt $5 ] && POOL=$5
  sed -i -E "s/^([[:space:]]*host-pool-mib:[[:space:]]*)[0-9]+/\1$POOL/" "$1"
  awk -v name="$(basename "$1")" -v v="$VMIB" -v m="$MB" -v k="$KV" -v p="$POOL" -v d="$5" \
    'BEGIN{printf "钉扎池 %s: vram=%.1fG 模型=%.1fG kv=%.1fG -> host-pool=%.1fG（默认封顶 %.1fG）\n", name, v/1024, m/1024, k/1024, p/1024, d/1024}' "$1"
}
tune /opt/qwen4-uncensored-iq4r.yaml /opt/models/qwen4-35b-a3b-uncensored-iq4r-v4.rad 512000 93 8192
tune /opt/qwen4-uncensored-iq3r-df2.yaml /opt/models/qwen4-35b-a3b-uncensored-iq3r-v4-df2.rad 1048576 62 10240