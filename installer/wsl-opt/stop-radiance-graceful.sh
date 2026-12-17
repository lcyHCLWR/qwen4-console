#!/bin/bash
# 优雅停止：用于开了 prefix-cache-save 的配置（等存档写完再退）。
# 与 stop-radiance.sh 的区别：那个是"腾显卡"用的，SIGTERM 后 2 秒就 SIGKILL；
# 这个会等到进程自己退出（最多 WAIT 秒），因为 200K 上下文的存档有 2.4–8 GiB。
#
# 为什么必须有它：用 2 秒的强杀，存档只会留下 prefix-cache.bin.tmp，
# 重启时日志是 "no /opt/kv/prefix-cache.bin to load, starting cold"，等于没存。
set -u
WAIT=${WAIT:-180}
ARCHIVE=${ARCHIVE:-/opt/kv/prefix-cache.bin}

if ! pgrep -f 'build-clang/bin/radiance' >/dev/null; then
  echo "radiance 没在跑"
  exit 0
fi

echo "SIGTERM，等待存档写完（最多 ${WAIT}s）…"
pkill -TERM -f 'build-clang/bin/radiance' 2>/dev/null
t0=$(date +%s)
while pgrep -f 'build-clang/bin/radiance' >/dev/null; do
  if [ $(( $(date +%s) - t0 )) -ge "$WAIT" ]; then
    echo "超过 ${WAIT}s 仍未退出，SIGKILL（存档可能不完整）"
    pkill -KILL -f 'build-clang/bin/radiance' 2>/dev/null
    exit 1
  fi
  sleep 1
done

echo "已退出，用时 $(( $(date +%s) - t0 ))s"
grep -i 'prefix cache: saved' /opt/logs/radiance.log | tail -1
ls -lh "$ARCHIVE"* 2>/dev/null || echo "（没有存档文件；这个配置可能没开 prefix-cache-save）"
