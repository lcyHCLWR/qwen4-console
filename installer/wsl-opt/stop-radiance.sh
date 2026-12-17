#!/bin/bash
# 停止 Radiance：优雅停（等它写完前缀缓存再退），超时才强杀。
# 2026-12-13 改：原来只等 2 秒，大对话的 prefix-cache-save 写到一半就被 SIGKILL，
# 留下 prefix-cache.bin.tmp、下次启动仍冷读（实测 268k 对话只写了 465 MB 就被杀）。
set -u
PIDS=$(pgrep -f 'build-clang/bin/radiance' || true)
if [ -z "$PIDS" ]; then
  echo "radiance 没在跑"
  exit 0
fi

GRACE=${STOP_GRACE:-60}          # 秒；默认给 60 秒，足够 200k 级对话写盘
pkill -TERM -f 'build-clang/bin/radiance' 2>/dev/null
for i in $(seq 1 "$GRACE"); do
  pgrep -f 'build-clang/bin/radiance' >/dev/null || break
  [ $((i % 5)) -eq 0 ] && echo "  等待退出 ${i}s（正在写前缀缓存）"
  sleep 1
done

if pgrep -f 'build-clang/bin/radiance' >/dev/null; then
  echo "  超过 ${GRACE}s 未退出，强制终止（本次存档作废）"
  pkill -KILL -f 'build-clang/bin/radiance' 2>/dev/null
  sleep 1
  pgrep -f 'build-clang/bin/radiance' >/dev/null && { echo "仍在运行，放弃"; exit 1; }
  exit 0
fi

echo "已优雅停止（${i}s）"
[ -f /opt/prefix-cache.bin ] && ls -lh /opt/prefix-cache.bin
exit 0
