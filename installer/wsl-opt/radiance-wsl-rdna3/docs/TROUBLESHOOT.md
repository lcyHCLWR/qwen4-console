# 故障排查 / Troubleshooting

[中文](#中文) ｜ [English](#english)

按你看到的**第一条异常**查表；每条都给验证命令，别凭感觉改。
Look up the **first symptom** you see. Each row gives a command — do not guess.

---

<a id="中文"></a>
## 中文

### 启动阶段

| # | 症状 | 原因 | 处置 |
|---|---|---|---|
| 1 | `ROCk module is NOT loaded` | 用了系统 5.7 的 `libhsa-runtime64` | 只用 `/opt/rocm/bin/rocminfo` 验证；**不要**卸 5.7 的包，也不要软链 libhsakmt |
| 2 | rocminfo 看不到 `gfx1100` | 缺 DXG 检测 / 缺 librocdxg | `HSA_ENABLE_DXG_DETECTION=1 /opt/rocm/bin/rocminfo \| grep gfx`；确认 `rocdxg-roct` 已装 |
| 3 | `out of memory`，卡上只剩几十 MiB | `host-pool-mib` 太小，专家溢出 | 加 2–4 GiB；20 GB 卡上 12288 是实测可用值 |
| 4 | 启动卡住，日志 `no queue advance for 5 s` | 上一次进程被强杀，GPU 队列状态脏 | `wsl --shutdown` 再起（WSL 下唯一可靠办法） |
| 5 | （旧构建）`bundle_code_object` 段错误 | 2.9.0 之前的预载崩在这；**当前构建已不崩**（2026-12-14：3955 kernel / 244 ms） | **不要**设 `RADIANCE_NO_PRELOAD`——设了会踩 #31 |
| 6 | `plugin 'libr3d' declines this machine`，随后几百条 `no op reads it` | 没有 `/sys/class/kfd`，且 `r3d_rows.cpp` 的 `/dev/dxg` 兜底没打 | 跑 `scripts/deploy.sh check`，看源码改动 A |
| 7 | `Address already in use` | 上一进程没退干净，或缺 0004 | `/opt/stop-radiance.sh` 后重试；确认 0004 已打 |
| 8 | `E radiance takes its settings from a YAML file` | 命令行多传了参数 | 引擎**只接受 `--config`**，其余选项写进 YAML（如 `live: true`、`expert-stats:`） |

### 运行阶段

| # | 症状 | 原因 | 处置 |
|---|---|---|---|
| 9 | 桌面隔一会儿卡几秒 | `gpu-headroom-mib` 太小 | 1024 是实测下限；卡就加到 1536/2048，可用显存相应减少 |
| 10 | decode 明显低于预期 | 先怀疑测量口径 | **64 token 会把预热算进 decode**（同一配置 493k：64 token 测 77–125，256 token 测 186）；改用 ≥256 token |
| 11 | 同一 prompt 第二次快得离谱（ttft 1 s） | 命中前缀缓存（`cache 32768`） | 测性能时每发之间重启服务，或换 prompt |
| 12 | 重启后 `cache_hit=0` | 配了 `checkpoint-dir`：磁盘模式下快照被静默跳过 | 去掉 `checkpoint-dir`，只用 `prefix-cache-save` |
| 13 | 存档只有 `prefix-cache.bin.tmp`，重启 `no ... to load` | 用了 2 秒强杀的 `stop-radiance.sh` | 用 `stop-radiance-graceful.sh`；32k 存档 1.2 GiB / 1.6 s，200k 要 2.4–8 GiB / 7.7 s |
| 14 | 200k 只恢复 6–11 万 token | `prefix-cache-mib` 太小（不是槽位） | 200k 全量：`prefix-cache-mib: 2048` + `checkpoint-slots: 128` + `kv-cache-dtype: i6r` |
| 15 | 恢复后第一发卡满看门狗 | 跨重启恢复在新进程第一发上较慢 | 启动后先发 1–2 token 的 dummy，再发正文 |
| 16 | 内存吃紧，WSL 只剩几 GiB | `ngram-placement: ram` 吃掉 19 GiB | 改 `disk` |
| 17 | 长 prompt 报形状不支持 | 少量算子没有宿主实现（本次构建 9/1655） | 正常现象；降低 `max-model-len` |
| 18 | `No API key for provider: radiance` | `apiKeyEnv` 指向的 key 不存在 | 在 `.dsh/.credentials.yaml` 的 refs 里加 `RADIANCE_API_KEY`，或去掉 `apiKeyEnv` |
| 30 | 加载大前缀缓存后 decode 变慢，专家显存从约 6 GiB 掉到约 3.8 GiB | 缓存里的活跃会话占住 VRAM KV，专家被挤走 | 接续与速度的交换；要速度就清 `/opt/prefix-cache.bin`，要接续就接受 |
| 31 | 启动后第一个请求挂死：`no queue advance`/`packet type 1`，或 step 线程停 futex；`gdb` 见 rank 线程在 `module_load`（HSA），step 线程等 `RankBarrier`；主机有 `0x141` WATCHDOG dump | 设了 `RADIANCE_NO_PRELOAD=1`：kernel 模块在运行中的 kernel 底下懒加载，WSL2/DXG 挂死队列 | 去掉 `RADIANCE_NO_PRELOAD`，让启动时空闲预载（2.9.0 构建实测 3955 kernel / 244 ms，diagnose 全套通过） |

### WSL 特有（会误导判断，务必先看）

| # | 现象 | 真相 |
|---|---|---|
| 19 | 日志 `chained launches: on` | 只是插件声明。真正的门是 `chain_ok = (!host_kargs && n_cu>=16)`，WSL 必然 host kargs → **链式永远关**。不要据此认为"2.8/2.9 的链式更快" |
| 20 | 想让链式真开：`RADIANCE_AQL_HOST_CHAIN=1` | 计数器在 host 内存，内核每步轮询过 PCIe：decode 从 248 掉到 **45 tok/s**。不要开 |
| 21 | 读不到 GPU 温度/频率 | WSL 下 `hwmon`、`pp_dpm_*` 都是空，跑分漂移无法归因；同一配置不同时段可差 20% |
| 22 | `wsl --shutdown` 后源码树/脚本不见了 | `/tmp` 会被清空。源码、prompt、脚本放 `/opt` 或 `/mnt/d` |
| 23 | codeberg 只有 ~100 KB/s | 源码 80 MB 先下到 Windows 再解压；模型走 `hf-mirror.com` |

### 视觉

| # | 症状 | 原因 | 处置 |
|---|---|---|---|
| 24 | 发图后"挂死"，或随后文本也 OOM | 大概率**不是视觉**，是 host pool 太小（见 #3） | 先加 host pool，再单独验视觉 |
| 25 | 视觉塔一加载就 OOM | 塔默认放显存（约 850 MiB） | 设 `vision-tower-placement: ram`，host pool 加 1 GiB |
| 26 | `/v1/models` 里 `image: false` | `mm-max-patches: 0`（纯文本） | 设 `16384` 或 `auto`，重启 |
| 27 | OCR 数字读错一位 | 量化模型的精度边界 | 提高分辨率、别用极小字号 |

### DSH 自启

| # | 症状 | 原因 | 处置 |
|---|---|---|---|
| 28 | 发消息后很久才报传输错误 | 插件在拉服务，但引擎起不来 | 看 `/opt/logs/radiance.log` 的 `E` 行（多数回到 #3） |
| 29 | 插件日志 `start attempt failed` 但服务其实起来了 | `pgrep -cf 'build-clang/bin/radiance'` 自匹配 | 用 `pgrep -cf '[b]uild-clang/bin/radiance'`，改完重启 DSH |

### 怎么快速把现场留下

```bash
tail -40 /opt/logs/radiance.log          # 引擎日志（每次启动清空）
bash scripts/doctor.sh                   # 只读体检，PASS/FAIL 表
curl -s 127.0.0.1:8000/v1/models         # 服务在跑吗、报什么模型和能力
```

---

<a id="english"></a>
## English

### Startup

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | `ROCk module is NOT loaded` | The distro's 5.7 `libhsa-runtime64` is shadowing ROCm | Verify with `/opt/rocm/bin/rocminfo` only; do not uninstall the 5.7 packages, do not symlink libhsakmt |
| 2 | rocminfo shows no `gfx1100` | DXG detection off, or librocdxg missing | `HSA_ENABLE_DXG_DETECTION=1 /opt/rocm/bin/rocminfo \| grep gfx`; check `rocdxg-roct` is installed |
| 3 | `out of memory`, only tens of MiB left on the card | `host-pool-mib` too small, experts spill | Raise it by 2–4 GiB; 12288 is the measured value for a 20 GB card |
| 4 | Startup hangs, `no queue advance for 5 s` | Previous process was killed hard; queue state is stale | `wsl --shutdown`, then start again — the only reliable fix under WSL |
| 5 | `bundle_code_object` segfault (older builds) | Preload crashed there before 2.9.0; **not on the current build** (2026-12-14: 3955 kernels / 244 ms) | Do **not** set `RADIANCE_NO_PRELOAD` — it lands you on #31 |
| 6 | `plugin 'libr3d' declines this machine`, then hundreds of `no op reads it` | No `/sys/class/kfd` and the `/dev/dxg` fallback is missing | `scripts/deploy.sh check`, source change A |
| 7 | `Address already in use` | Stale process, or patch 0004 missing | `/opt/stop-radiance.sh`, retry; confirm 0004 |
| 8 | `E radiance takes its settings from a YAML file` | Extra CLI flags | The engine takes **`--config` only**; move every option into the YAML (`live: true`, `expert-stats:`) |

### Runtime

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 9 | Desktop stutters every few seconds | `gpu-headroom-mib` too small | 1024 is the measured floor; raise to 1536/2048, at the cost of model VRAM |
| 10 | Decode much lower than expected | Suspect the measurement first | **64-token generations count warm-up**: same config, 493k — 77–125 tok/s with 64 tokens, 186 with 256 |
| 11 | Same prompt is absurdly fast the second time (ttft 1 s) | Prefix-cache hit (`cache 32768`) | Restart between runs, or change the prompt |
| 12 | `cache_hit=0` after a restart | `checkpoint-dir` is set; snapshots are skipped in disk mode | Drop `checkpoint-dir`, keep `prefix-cache-save` only |
| 13 | Only `prefix-cache.bin.tmp` exists, next start says `no ... to load` | `stop-radiance.sh` kills after 2 s | Use `stop-radiance-graceful.sh`; 32k saves 1.2 GiB in 1.6 s, 200k needs 2.4–8 GiB / 7.7 s |
| 14 | 200k restores only 60–110k tokens | `prefix-cache-mib` is the bottleneck, not the slots | For 200k: `prefix-cache-mib: 2048`, `checkpoint-slots: 128`, `kv-cache-dtype: i6r` |
| 15 | First request after a restore hits the watchdog | Cross-restart restore is slow on the first request | Send a 1–2 token dummy first |
| 16 | WSL low on RAM | `ngram-placement: ram` costs 19 GiB | Switch to `disk` |
| 17 | Long prompt reports an unsupported shape | A few ops have no host kernel (9 of 1655 in this build) | Expected; lower `max-model-len` |
| 18 | `No API key for provider: radiance` | The `apiKeyEnv` key does not exist | Add `RADIANCE_API_KEY` to the refs, or drop `apiKeyEnv` |
| 30 | Decode slows after a big prefix cache loads; expert VRAM drops from ~6 to ~3.8 GiB | A live session in the cache holds VRAM KV, pushing experts out | The continuity-vs-speed trade; clear `/opt/prefix-cache.bin` for speed, or accept it for continuity |
| 31 | First request after start hangs: `no queue advance` / `packet type 1`, or the step thread parks in futex; `gdb` shows the rank thread in `module_load` (HSA) and the step thread on `RankBarrier`; host writes a `0x141` WATCHDOG dump | `RADIANCE_NO_PRELOAD=1` was set: modules load lazily while kernels run, which hangs the queue under WSL2/DXG | Drop `RADIANCE_NO_PRELOAD` so modules preload while the card is idle (3955 kernels in 244 ms on 2.9.0; full diagnose passed) |

### WSL-specific (these mislead people)

| # | What you see | What it really means |
|---|---|---|
| 19 | `chained launches: on` in the log | Plugin declaration only. The real gate is `chain_ok = (!host_kargs && n_cu>=16)` and WSL always uses host kernargs, so **chaining is always off**. Do not conclude "chaining is why 2.8 is faster" |
| 20 | Forcing it with `RADIANCE_AQL_HOST_CHAIN=1` | The counter lives in host memory and every block polls it over PCIe: decode drops from 248 to **45 tok/s**. Keep it off |
| 21 | No GPU temperature or clocks | `hwmon` and `pp_dpm_*` are empty under WSL, so drift cannot be attributed; the same config varies ~20% between runs |
| 22 | Source tree or scripts vanished after `wsl --shutdown` | `/tmp` is cleared. Keep sources, prompts and scripts in `/opt` or `/mnt/d` |
| 23 | codeberg runs at ~100 KB/s | Download the 80 MB source on Windows first; point `HF_ENDPOINT` at a mirror for the model files |

### Vision

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 24 | Hangs after sending an image, or text OOMs afterwards | Usually **not** vision — the host pool is too small (#3) | Raise the host pool first, then test vision alone |
| 25 | The tower OOMs on load | The tower sits in VRAM (~850 MiB) by default | `vision-tower-placement: ram`, add 1 GiB to the host pool |
| 26 | `/v1/models` reports `image: false` | `mm-max-patches: 0` (text-only) | Set `16384` or `auto`, restart |
| 27 | OCR misreads a digit | Quantization limit | Raise the resolution, avoid tiny fonts |

### DSH autostart

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 28 | Long wait, then a transport error | The plugin is starting the engine but it fails | Check the `E` lines in `/opt/logs/radiance.log` (usually #3) |
| 29 | Plugin logs `start attempt failed` although the server is up | `pgrep -cf 'build-clang/bin/radiance'` matches itself | Use `pgrep -cf '[b]uild-clang/bin/radiance'`, restart DSH |

### Capturing the scene

```bash
tail -40 /opt/logs/radiance.log          # engine log (cleared on each start)
bash scripts/doctor.sh                   # read-only health table
curl -s 127.0.0.1:8000/v1/models         # is it serving, which model, which capabilities
```
