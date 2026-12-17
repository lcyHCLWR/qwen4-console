#!/usr/bin/env bash
# doctor.sh —— 只读体检。不启动服务、不改任何文件。
# 用法：bash scripts/doctor.sh
# 输出：每行 [PASS] / [FAIL] / [WARN]，最后一行汇总。给不熟悉细节的人（或 agent）一个客观判断。

set -u
RAD_SRC=${RAD_SRC:-/opt/radiance29}
pass=0; fail=0; warn=0

ok()   { printf '[PASS] %-28s %s\n' "$1" "${2:-}"; pass=$((pass+1)); }
bad()  { printf '[FAIL] %-28s %s\n' "$1" "${2:-}"; fail=$((fail+1)); }
meh()  { printf '[WARN] %-28s %s\n' "$1" "${2:-}"; warn=$((warn+1)); }

echo "== radiance-wsl-rdna3 doctor =="
echo "host: $(uname -sr)"
echo

# --- 1. 是不是 WSL2 ---
if grep -qi microsoft /proc/version 2>/dev/null; then
  ok "wsl2" "$(uname -r)"
else
  bad "wsl2" "不是 WSL 内核；本仓库只处理 WSL2"
fi

# --- 2. DXG 桥 ---
if [ -e /dev/dxg ]; then ok "dev-dxg" "/dev/dxg 存在"; else bad "dev-dxg" "缺 /dev/dxg（WSL 的 GPU 桥没暴露）"; fi

# --- 3. GPU 可见性 ---
# 优先用 ROCm 自带的那份（Ubuntu 5.7 的 rocminfo 可能看不到 DXG 设备）
ROCINFO=/opt/rocm/bin/rocminfo
[ -x "$ROCINFO" ] || ROCINFO=$(command -v rocminfo || true)
if [ -z "$ROCINFO" ]; then
  bad "rocminfo" "没装 rocminfo（见 docs/DEPLOY.md §2）"
elif HSA_ENABLE_DXG_DETECTION=1 "$ROCINFO" 2>/dev/null | grep -q 'gfx1100'; then
  gpu=$(HSA_ENABLE_DXG_DETECTION=1 "$ROCINFO" 2>/dev/null | grep -A3 'Name:.*gfx1100' | grep -m1 'Marketing Name' | sed 's/.*Marketing Name: *//')
  ok "gpu-gfx1100" "gfx1100  ${gpu:-}"
else
  bad "gpu-gfx1100" "rocminfo 没看到 gfx1100（DXG 检测没开，或驱动/ROCm 不对）"
fi

# --- 4. ROCm 版本与 hipcc 桩 ---
if [ -d /opt/rocm ]; then
  ok "rocm-dir" "$(cat /opt/rocm/.info/version 2>/dev/null || echo /opt/rocm)"
else
  bad "rocm-dir" "缺 /opt/rocm"
fi
if [ -x /usr/local/bin/hipcc ]; then ok "hipcc-stub" "/usr/local/bin/hipcc"; else
  meh "hipcc-stub" "缺 hipcc 桩（ROCm 7 移除了它；构建才需要，见 docs/DEPLOY.md §2）"
fi

# --- 5. DXG 桥组件（librocdxg）---
# 注意：不需要把 libhsakmt.so.1 软链到 librocdxg。引擎链的是 /opt/rocm/lib 下的
# libhsa-runtime64（7.2.4 自带 DXG 支持），系统那份 5.7 的 libhsakmt 留着无害。
if ls /opt/rocm/lib/librocdxg.so* >/dev/null 2>&1; then
  ok "librocdxg" "$(ls /opt/rocm/lib/librocdxg.so.1.* 2>/dev/null | tail -1)"
else
  bad "librocdxg" "缺 /opt/rocm/lib/librocdxg.so*（装 rocdxg-roct 1.2.2）"
fi
which_rocminfo=$(command -v rocminfo 2>/dev/null || true)
case "$which_rocminfo" in
  /opt/rocm/bin/*) ok "rocminfo-path" "$which_rocminfo" ;;
  "")              bad "rocminfo-path" "PATH 里没有 rocminfo" ;;
  *)               meh "rocminfo-path" "$which_rocminfo（Ubuntu 5.7 版；请用 /opt/rocm/bin/rocminfo 验证）" ;;
esac

# --- 6. 构建产物 ---
BIN=$RAD_SRC/build-clang/bin/radiance
if [ -x "$BIN" ]; then ok "radiance-bin" "$BIN"; else bad "radiance-bin" "缺 $BIN（没构建，见 docs/DEPLOY.md §2）"; fi

# --- 7. 补丁是否已打（挑 3 个特征行）---
chk_patch() {
  local name="$1" file="$2" pattern="$3"
  if [ -f "$file" ] && grep -q "$pattern" "$file" 2>/dev/null; then ok "patch:$name" "$(basename "$file")"; else
    bad "patch:$name" "未打或源码不在（$file 里没有 $pattern）"
  fi
}
chk_patch "0001-host-kargs" "$RAD_SRC/core/device/aql.cpp" 'host_kargs'
chk_patch "0005-bf16-hc-write" "$RAD_SRC/libr3d/r3d_rows.cpp" 'hc_write_read_bf16'
chk_patch "0007-ngram-disk" "$RAD_SRC/core/place/planner.cpp" 'ngram_to_disk'

# --- 8. 模型 ---
MODEL=${MODEL:-/opt/models/qwen4-35b-a3b-iq3r-v4.rad}
if [ -f "$MODEL" ]; then
  sz=$(stat -c %s "$MODEL" 2>/dev/null || echo 0)
  ok "model" "$MODEL ($(( sz / 1000000000 )) GB)"
else
  bad "model" "缺 $MODEL（见 docs/DEPLOY.md §1）"
fi

# --- 9. 磁盘 ---
avail=$(df -Pk /opt 2>/dev/null | awk 'NR==2{print int($4/1024/1024)}')
if [ -n "${avail:-}" ] && [ "$avail" -ge 5 ]; then ok "disk-opt" "${avail} GiB 可用"; else
  meh "disk-opt" "${avail:-?} GiB 可用（低于 5 GiB 会构建失败）"
fi

# --- 10. 内存 ---
mem=$(free -g | awk 'NR==2{print $7}')
if [ -n "${mem:-}" ] && [ "$mem" -ge 16 ]; then ok "ram-available" "${mem} GiB"; else
  meh "ram-available" "${mem:-?} GiB（host pool 要 10–12 GiB，加 WSL 自身开销）"
fi

# --- 11. 端口 ---
if ss -ltn 2>/dev/null | grep -q ':8000'; then
  meh "port-8000" "已被占用（服务在跑，或别的进程）"
else
  ok "port-8000" "空闲"
fi

# --- 12. 启停脚本 ---
for s in run-radiance.sh start-radiance-bg.sh stop-radiance.sh; do
  if [ -x "/opt/$s" ]; then ok "script:$s" "/opt/$s"; else meh "script:$s" "缺 /opt/$s（docs/DEPLOY.md §4 会装）"; fi
done

echo
echo "== 汇总: PASS=$pass FAIL=$fail WARN=$warn =="
[ "$fail" -eq 0 ] || { echo "有 FAIL：按 docs/DEPLOY.md 对应章节补齐后重跑。"; exit 1; }
echo "可以进入 docs/DEPLOY.md §6（验收）。"
