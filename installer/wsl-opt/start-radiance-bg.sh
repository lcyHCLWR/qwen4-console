#!/bin/bash
# 从外部拉起 Radiance：立刻返回，服务在 setsid 里继续跑。
# 安装到 /opt（插件和 DSH 都按这个路径调用）。CFG 由 RADIANCE_CONFIG 指定。
#
# 2026-12-11 修复：原来这里也 flock 了 /run/radiance.lock，而 run-radiance.sh 内部
# 还要 flock 一次；父进程的锁没释放时子进程直接「已在运行」退出 —— 这就是
# 「有时启不来、显存一点没动」的原因。现在只用端口判断，锁交给 run-radiance.sh 独占。

if curl -s -m 2 http://127.0.0.1:8000/v1/models >/dev/null 2>&1; then
  echo "radiance 已在运行"
  exit 0
fi

mkdir -p /opt/logs
setsid /opt/run-radiance.sh >>/opt/logs/radiance-wrapper.log 2>&1 </dev/null &
disown
# 多留 1 秒：让子进程先完成 setsid 分离，避免 wsl.exe 立刻退出把它带走
sleep 1
echo "started"
