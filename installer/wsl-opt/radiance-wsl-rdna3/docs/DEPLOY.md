# 在 WSL2 / RX 7000 系上部署 Radiance

[中文](#中文) ｜ [English](#english)

---

<a id="中文"></a>
## 中文

> 基线：Radiance **v2.9.0** / ROCm **7.2.4** / **IQ3R-V4 + DFlash2 容器** / RX 7900 XT 20 GB。
> 三个脚本：`scripts/prepare.sh`（装前置 + 下载）→ `scripts/deploy.sh`（补丁 + 改源码 + 编译）→ `scripts/verify.sh`（验收）。

### 0 前提

| 项 | 要求 |
|---|---|
| 系统 | Windows 11（虚拟化开启）+ AMD Adrenalin 驱动 |
| 磁盘 | ≥150 GB（构建 6.5 GB + 模型 37–40 GB + ROCm 5 GB） |
| 内存 | ≥32 GiB 可用（host pool 12 GiB） |
| 显卡 | gfx1100 / 20 GB 起（7900 XT / XTX） |

### 1 文件准备

```bash
MODEL=iq3r bash scripts/prepare.sh          # 前置 + 源码 + 补丁 + 模型
bash scripts/prepare.sh prereqs             # 只做 WSL 检查 / ROCm / librocdxg
bash scripts/prepare.sh fetch               # 只下载源码、补丁、模型
```

环境变量：`MODEL`（`df2|iq3r|iq4r|none`，默认 `df2`）、`RAD_SRC`（`/opt/radiance29`）、`RAD_PATCHES`（`/opt/radiance-patches`）、`MODELS_DIR`（`/opt/models`）、`DEBS_DIR`（`/opt/debs`）、`HF_ENDPOINT`（默认 `https://hf-mirror.com`）、`VER`、`ROCM_VER`、`ROCDXG_VER`、`SKIP_PREREQS=1`。断点续传：重跑即可。

| # | 项 | 怎么来 | 特殊说明 |
|---|---|---|---|
| 1 | **WSL2 + Ubuntu-24.04** | Windows 侧 `wsl --install -d Ubuntu-24.04` | `.wslconfig`：`memory=48GB`（硬上限，超了 OOM kill）、`swapFile` 与 `crashDumpFolder` 放 **E 盘**、改完 `wsl --shutdown`；要能看到 `/dev/dxg` |
| 2 | **ROCm 7.2.4** | 脚本 `prereqs`（官方 apt 源） | 验证只认 `/opt/rocm/bin/rocminfo`；系统自带的 5.7 版 `libhsa-runtime64` 会抢先 |
| 3 | **librocdxg**（`rocdxg-roct` 1.2.2） | 脚本自动下载（GitHub Releases，WSL 里不通就退回 `ghfast.top` 镜像，带 sha256 校验） | 离线时把 `rocdxg-roct_1.2.2_amd64.deb` 放进 `/opt/debs/`；**不要**用系统 `libhsakmt.so.1` 软链替代 |
| 4 | 源码 v2.9.0 | 脚本 `fetch`（codeberg，约 80 MB） | 解压到 `/opt/radiance29` |
| 5 | 补丁 ×8（`0001–0008`） | 脚本从 `patches/` 复制 | 0001 的 hunk 4、0002 的两处由 `deploy.sh` 代做 |
| 6 | 模型容器 | 脚本 `fetch`（见下表） | 3R / 4R 二选一 |
| 7 | `scripts/deploy.sh` | 仓库自带 | 幂等，可反复跑 |
| 8 | 配置 | `configs/qwen4-iq3r-1m-df2.yaml` → `/opt/` | 换容器只改 `model` 一行 |
| 9 | 起停脚本 ×4 | `scripts/` 复制到 `/opt/` | 开了 `prefix-cache-save` 必须用 `stop-radiance-graceful.sh` |
| 10 | `hipcc` 桩 | **deploy.sh 自动创建** | ROCm 7 已移除 hipcc，CMake 仍要找它 |

**模型选择（按显存挑）**（国内走 hf-mirror；官方把域名换成 `huggingface.co`）：

| 模型 | 建议显存 | 仓库 | 大小 |
|---|---|---|---|
| **IQ3R-V4 + DFlash2** | 20 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ3R-V4-DFlash2` | 36.1 GiB |
| MX2.8 + DFlash2 | **16 GB** | `davetha/Qwen4-35B-A3B-Radiance-MX2.8-DFlash2` | 35.3 GiB |
| Swift MX3.2 + DFlash2 | **20 GB** | `davetha/Swift-Qwen4-35B-A3B-Radiance-MX3.2-DFlash2` | 36.9 GiB |
| IQ4R-V4 + DFlash2 | 24 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4-DFlash2-MultilingualFix` | 39.9 GiB |
| IQ8R-V4 + DFlash2（可开CPU Tail） | 24 GB 显存 + 64 GB 内存 | `davetha/Swift-Qwen4-35B-A3B-Radiance-IQ8R-V4-DFlash2` | 54.2 GiB |
| IQ3R-V4（MTP） | 20 GB | `rkcth/Qwen4-35B-A3B-Radiance-IQ3R-v4` | 36.7 GiB |
| IQ4R-V4（MTP） | 24 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4` | 39.8 GiB |

> 前五行带 DFlash2 草稿头，需要补丁 0008；后两行是容器自带的 MTP 头，不依赖那个 kernel，兼容性最好。
> MX2.8 和 Swift MX3.2 是按显存特调的（分别为 16 GB / 20 GB），显存够也不用改配置。
> 两个 `Swift-` 容器量化的是 `ukisai/Swift-Qwen4-35B-A3B` 基座，不是原版模型。
> 除默认的 df2 之外，其余容器要手动下载后改配置里的 `model:` 与模型名。

### 2 构建

```bash
RAD_SRC=/opt/radiance29 RAD_PATCHES=/opt/radiance-patches bash scripts/deploy.sh all
```

`all` = 打补丁 + 源码改动 + 检查 + 编译（32 核约 6 分钟）。`fix` 只改源码，`build` 只编译，`check` 只体检。
环境变量：`RAD_SRC` / `RAD_PATCHES` / `RAD_BUILD` / `RAD_GPU`（`gfx1100`）/ `ROCM` / `JOBS`。

| 改动 | 文件 | 必要性 |
|---|---|---|
| 0001（4/5 自动）+ hunk 4 | `core/device/aql.cpp` | 必需；不改起不来 / 启动 SIGSEGV |
| 0002 + 手工 | `aql.cpp`、`device.h`、`core/engine.cpp` | 预加载启动时执行；**不要设 `RADIANCE_NO_PRELOAD`**（设了会踩 TROUBLESHOOT #31） |
| 0003 | `core/device/aql.cpp` | 必需；DXG 无 GPU 虚拟内存，池整体 carve |
| 0004 | `core/server/http.cpp` | 必需；`SO_REUSEADDR`，否则重启撞 TIME_WAIT |
| 0005 | `libr3d/r3d_rows.cpp` | 必需；补 `hc_write_read_bf16` 设备行 |
| 0006 | `core/runtime/issue.cpp` | 调试用，**默认不装**（`deploy.sh` 跳过，`RAD_DEBUG=1` 才打）：`RADIANCE_TRACE_ISSUE=1` 派发追踪；同步会隐藏异步竞态；已编译时零开销 |
| 0007 | `core/place/planner.cpp` | 配置相关；只用 `ngram-placement: disk` 才需要 |
| 0008 | `libr3d/r3dh_attn_window.hip`、`r3d_rows.cpp`、`r3d_plugin.h` | 用 DFlash2 草稿头才需要；补 head_dim 128 / gqa 8 / int8 缓存的窗口注意力 |
| 0009 | `core/runtime/cputail.h` | `kCtFbFf` 384→512；单卡 tp 1 的 512 宽专家才进得了 CPU-tail 准入（只影响 `RADIANCE_CPU_TAIL=1`；不改则 tail 报 `armed` 但一层都不接管、无日志） |
| 0010 | `core/runtime/issue.cpp`、`core/device/aql.cpp` | 调试用，**默认不装**（`deploy.sh` 跳过，`RAD_DEBUG=1` 才打）：8192 条派发环形缓冲，stuck-exit 前 dump；只覆盖设备侧 stall，尚未验证 |
| 源码 A | `libr3d/r3d_rows.cpp` | 必需；无 `/sys/class/kfd` 时认 `/dev/dxg`，否则插件拒绝加载 |
| 源码 B | `core/place/planner.cpp` | 兜底；host-only 且不可映射的权重进 host pool |

必须 clang（GCC 编不过 `abi/rad_builder.h`）。产物 `build-clang/bin/radiance`（≈171 MiB）。

> 这套方案**不支持链式派发**：WSL 没有 `/dev/kfd`，kernargs 只能在主机内存，引擎启动日志会写 `chained launches: off`。不要尝试用 `RADIANCE_AQL_HOST_CHAIN=1` 强制打开（decode 会掉到 45 tok/s）。

### 3 配置

`configs/qwen4-iq3r-1m-df2.yaml` → `/opt/qwen4-iq3r-1m-df2.yaml`：

```yaml
# Radiance 2.9 / IQ3R-V4 / 1M i4r 全驻 KV
server:
  host: 0.0.0.0
  port: 8000
memory:
  gpu-headroom-mib: 1024
  queue-reserve: 4
models:
  qwen4-iq3r-df2:
    model: /opt/models/qwen4-35b-a3b-iq3r-v4-df2.rad
    tp: 1
    kv-cache-dtype: i4r
    max-num-seqs: 1
    max-model-len: 1048576
    num-speculative-tokens: 3
    draft-window: adaptive
    draft-suffix: off
    draft-suffix-max: 6
    placement: expert_tiered
    host-pool-mib: 12288
    ngram-placement: disk
    kv-resident: 1048576
    checkpoint-slots: 32
    # 视觉塔放主机内存（省 852 MiB 显存给专家；识图时读权重走 PCIe，低频可接受）
    vision-tower-placement: ram
    max-num-batched-tokens: 2048

    # 主机侧前缀缓存：结束的对话把 KV 留在内存，命中就不用重新 prefill（0 = 关）
    prefix-cache-mib: 8192
    # 跨重启：优雅退出时把缓存写到这个文件，下次启动校验通过就加载并删除它
    prefix-cache-save: /opt/prefix-cache.bin
```

实测（7900 XT，llama-benchy 0.4.0，冷请求、单并发）：

| 上下文 | prefill | decode | 显存 |
|---|---:|---:|---:|
| 30k | 5,088 tok/s | 142.5 tok/s | 17.4 GiB |
| 500k | 3,642 tok/s | 105.7 tok/s | 17.4 GiB |
| 空上下文首字 | 0.14 s TTFT | 160.8 tok/s | — |

| 配置项 | 值（可选） | 名称 | 说明 |
|---|---|---|---|
| `max-model-len` | `1048576` | 上下文长度 | 根据需要，最大 1M |
| `kv-resident` | `1048576` | KV 驻留 | 与 `max-model-len` 一致为全驻；**小于**则流式，长上下文更省显存但**掉速**，且无法离线缓存 |
| `kv-cache-dtype` | `i4r`（`i6r` `i8`） | KV 类型 | 1M 全驻时 6.4 GiB；`i6r` +50%，`i8` 加倍 |
| `host-pool-mib` | `12288` | 内存缓冲池 | 显存装不下的专家放这里；**太小**会 OOM |
| `gpu-headroom-mib` | `1024` | 显存保留量 | 留给桌面；**太大**减少可用显存，**太小**桌面卡顿 |
| `checkpoint-slots` | `32` | 前缀缓存槽位 | 多轮对话做缓存匹配；**太小**命中率下降并重新 prefill |
| `prefix-cache-mib` | `8192` | 主机侧前缀缓存 | 结束的对话的 KV 拷到内存，命中免 prefill；**KV 流式时不可用** |
| `prefix-cache-save` | `/opt/prefix-cache.bin` | 跨重启缓存 | 优雅退出写盘，启动加载后删除；**必须**配 `prefix-cache-mib` |
| `max-num-batched-tokens` | `2048` | 单步 token 上限 | 和 `checkpoint-interval`、`max-model-len` 一起定：chunk 4096 要 `checkpoint-interval: 4096` 且窗口 ≤512K；8192 要 interval 8192 且 ≤256K；1M 只有 2048（QSA score plane 限制；`prefill-span: 2` 可在 1M 上开 4096，但 span arena 吃显存） |
| `num-speculative-tokens` | `3`（长上下文可用 `7`） | 草稿深度 | 只有 1/3/7 合法（`2` 直接启动失败）；短上下文用 3，长上下文（512K/1M）可用 7 |
| `ngram-placement` | `disk`（`ram`） | PLE 加载 | `disk` 把 19 GiB PLE 表放 SSD；`ram` 多占 19 GiB 内存 |
| `placement` | `expert_tiered`（`all`） | 专家分层 | 显存不足时下放专家；显存充足可 `all` 全驻 |
| `mm-max-patches` | `auto`（默认 16384） | 单次编码 patch 数 | 最大图（16×16 像素一块）；`0` = 纯文本、视觉塔不加载 |
| `vision-tower-placement` | `ram`（`vram`） | 视觉塔位置 | 放主机内存省 852 MiB 显存给专家；识图时读权重走 PCIe，低频可接受 |
| `draft-window` | `adaptive`（`fixed`） | 草稿窗口 | DFlash2 用 `adaptive`；与 `draft-suffix` 互斥 |
| `draft-suffix-max` | `6`（默认 `7`） | 后缀草稿长度 | 只有 `draft-suffix: on` 时生效；实测 6 与 7 无差异 |

**注释**

1. 不用重启缓存（或改用流式 KV）时，把 `prefix-cache-mib` 与 `prefix-cache-save` 两行删掉。
2. 前缀缓存实测（32k 对话）：退出 `saved 1.20 GiB in 1.6 s`；重启 `loaded in 0.4 s`；同 prompt `ttft 8.55s → 1.31s`。

### CPU-tail（可选）

`RADIANCE_CPU_TAIL=1` 打开，让 CPU 直接计算 host pool 里的专家，省掉 PCIe 搬运。只对**旋转 int8 专家**（IQ8R 这类）生效，trellis 的 IQ3R 不适用。要求 x86 主机有 AVX-512 F/BW/VNNI 或 AVX2+FMA+AVX-VNNI，不满足时启动打一行日志并保持关闭。**单卡 tp 1 必须先打补丁 0009**，否则 512 宽的专家过不了准入、tail 不接管。

IQ8R + 512K 窗口 + chunk 4096（`configs/swift-iq8r-512k-c4096.yaml`），20 GB 卡实测，llama-benchy 口径（`pp512`/`tg256`，`--no-cache`，depth 0 和 30k 各 3 runs、500k 1 run）：

| 场景 | CPU-tail 开 | CPU-tail 关 |
|---|---:|---:|
| 0 ctx tg256 | **69.8 t/s** | 51.8 t/s |
| 30k prefill | **1,717 t/s** | 1,653 t/s |
| 30k decode | **59.3 t/s** | 40.6 t/s |
| 500K prefill | **1,631 t/s** | 1,497 t/s |
| 500K decode | **54.1 t/s** | 30.8 t/s |

chunk 4096 需要同时设 `checkpoint-interval: 4096`（否则被默认 2048 卡住）；512K 是 chunk 4096 能过 QSA score plane 上限（chunk × ctx/4 ≤ 2 GiB）的最大窗口。

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `RADIANCE_CPU_TAIL` | off | `1` 打开 |
| `RADIANCE_CPU_TAIL_THREADS` | 7 | 每个 rank 的 worker 数；7950X 上实测 12–24 持平（比 7 快约 11%），≥31 掉到 10 t/s 以下 |
| `RADIANCE_CPU_TAIL_CPU0` | rank 的 CCD 顶核 | 第一个绑定的 CPU；rank r 用 `CPU0 + r*threads` |
| `RADIANCE_CPU_TAIL_CORES` | — | Intel 混合核：`p` 绑大核（默认 E 核） |
| `RADIANCE_CPU_TAIL_MAX` | all | 每层最多几个 CPU 任务 |
| `RADIANCE_CPU_TAIL_CHECK` | off | 卡上也算一遍并逐值对比（调试用，慢） |
| `RADIANCE_CPU_TAIL_WATCHDOG_MS` | 2000 | 等 merge 的时限，超时改由卡上重算 |
| `RADIANCE_CPU_TAIL_MAX_TIMEOUTS` | 3 | 超时几次后 tail 自动关闭 |
| `RADIANCE_CPU_TAIL_IDLE_MS` | 50 | worker 空闲多久后休眠 |
| `RADIANCE_CPU_TAIL_ISA` | auto | `avx2` / `avx512` 强制 ISA |
| `RADIANCE_CPU_TAIL_TEST_STALL` / `_AFTER` | off | 在指定层制造一次停摆，验证 watchdog 路径 |

### 4 启停

```bash
export RADIANCE_HOME=/opt/radiance29/build-clang/radiance_home
export HSA_ENABLE_DXG_DETECTION=1 RADIANCE_DXG=1
cd /opt/radiance29
setsid ./build-clang/bin/radiance --config /opt/qwen4-iq3r-1m-df2.yaml >> /opt/logs/radiance.log 2>&1 < /dev/null &
```

约 40 s 就绪。启动时预载全部 kernel module（日志 `device: N kernel(s) loaded ahead of the first request`，2.9.0 构建实测 3955 / 244 ms）。**不要设 `RADIANCE_NO_PRELOAD`**：关了会退化成运行中懒加载并挂死队列。**引擎只接受 `--config`**，其他选项要写进 YAML。

| 脚本 | 行为 | 何时用 |
|---|---|---|
| `run-radiance.sh` | 前台：flock、等就绪、预热一发 | 调试 |
| `start-radiance-bg.sh` | 后台拉起 | 日常 |
| `stop-radiance.sh` | SIGTERM，等 ≤60 s 写缓存，超时才 SIGKILL | 日常停（`STOP_GRACE=2` 可恢复"立刻掐"） |
| `stop-radiance-graceful.sh` | 等它自己退出（≤180 s） | **开了 `prefix-cache-save` 必须用** |

**桌面启动器**（`windows/` 目录，装到 `%USERPROFILE%\Radiance\` 并生成桌面快捷方式）：

| 文件 | 作用 |
|---|---|
| `radiance-start.cmd` / `radiance-start.ps1` | 双击即启动，窗口里显示 `[38s] 就绪 qwen4-iq3r` + 显存占用 + 缓存加载行 |
| `radiance-stop.cmd` / `radiance-stop.ps1` | 双击即停，窗口里显示"正在写前缀缓存"和存档大小 |
| `radiance-start.ps1 -WatchOnly` | 只观察不启动：DSH 插件自动拉起引擎时会弹出同一个窗口 |

> 停止脚本必须等缓存写完再退出。实测 27 万 token 的对话存档 2.6 GB、写盘 7 s；
> 旧版 2 秒强杀会留下 `prefix-cache.bin.tmp`，下次启动仍是冷读。

### 5 接入 DSH

`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `llm-pi-ai` 下：

```yaml
      radiance:
        displayName: Radiance (WSL Qwen4)
        api: openai-completions
        baseURL: http://127.0.0.1:8000/v1
        apiKeyEnv: RADIANCE_API_KEY
        headers:
          Authorization: Bearer radiance-local
        models:
          - id: qwen4-iq3r
            name: Qwen4 35B A3B IQ3R (Radiance WSL)
            contextWindow: 1048576
            maxTokens: 32768
            input: [text, image]
```

自动启停用插件 `@local/radiance-control`：`agent/pre-step` 发现 8000 不通时调 `start-radiance-bg.sh`。

### 6 验收

```bash
CONFIG=/opt/qwen4-iq3r-1m-df2.yaml bash scripts/verify.sh
# 期望：[PASS] 就绪 / model=... max_model_len=1048576 image=True / 文本 1 token / == 全部通过 ==
```

### 附录 A：图像识别

容器自带视觉塔，`/v1/models` 的 `capabilities.image` 为 `true`，走 OpenAI 兼容的 `image_url`（base64 data URL）。

```bash
IMAGE=/path/to.png bash scripts/verify.sh        # 端到端验视觉
```

```python
import base64, json, urllib.request
b64 = base64.b64encode(open("a.png","rb").read()).decode()
payload = {"model": "qwen4-iq3r", "max_tokens": 200, "temperature": 0, "messages": [{
  "role": "user", "content": [
    {"type": "text", "text": "Describe this image in one sentence."},
    {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64}}]}]}
req = urllib.request.Request("http://127.0.0.1:8000/v1/chat/completions",
        data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
print(json.loads(urllib.request.urlopen(req, timeout=240).read())["choices"][0]["message"]["content"])
```

配置项（`mm-max-patches`、`vision-tower-placement`）见 [§3 配置表](#3-配置)，这里不重复。

实测：一张 640×320、蓝底白字 "RADIANCE / WSL2 2026" 的 PNG，模型完整读出两行文字（`image=True`，返回一处句描述）。

注意：图越大 patch 越多、prefill 越慢；量化模型的 OCR 精度有限，别用极小字号。视觉 OOM 先查 `host-pool-mib`，不一定是视觉的锅。

---

<a id="english"></a>
## English

> Baseline: Radiance **v2.9.0** / ROCm **7.2.4** / **IQ3R-V4 + DFlash2 container** / RX 7900 XT 20 GB.
> Three scripts: `scripts/prepare.sh` (prereqs + downloads) → `scripts/deploy.sh` (patches + source edits + build) → `scripts/verify.sh` (acceptance).

### 0 Requirements

| Item | Requirement |
|---|---|
| OS | Windows 11 (virtualisation on) + AMD Adrenalin driver |
| Disk | ≥150 GB (build 6.5 GB + model 37–40 GB + ROCm 5 GB) |
| RAM | ≥32 GiB available (host pool 12 GiB) |
| GPU | gfx1100 / 20 GB or more (7900 XT / XTX) |

### 1 Files

```bash
MODEL=iq3r bash scripts/prepare.sh          # prereqs + source + patches + model
bash scripts/prepare.sh prereqs             # only WSL check / ROCm / librocdxg
bash scripts/prepare.sh fetch               # only source, patches, model
```

Environment: `MODEL` (`df2|iq3r|iq4r|none`, default `df2`), `RAD_SRC` (`/opt/radiance29`), `RAD_PATCHES` (`/opt/radiance-patches`), `MODELS_DIR` (`/opt/models`), `DEBS_DIR` (`/opt/debs`), `HF_ENDPOINT` (default: the mirror `prepare.sh` is set up with; point it at `https://huggingface.co` elsewhere), `VER`, `ROCM_VER`, `ROCDXG_VER`, `SKIP_PREREQS=1`. Re-run to resume downloads.

| # | Item | How | Notes |
|---|---|---|---|
| 1 | **WSL2 + Ubuntu-24.04** | On Windows: `wsl --install -d Ubuntu-24.04` | `.wslconfig`: `memory=48GB` (hard cap), keep `swapFile` and `crashDumpFolder` on a non-system drive, then `wsl --shutdown`; `/dev/dxg` must exist |
| 2 | **ROCm 7.2.4** | `scripts/prepare.sh prereqs` (official apt repo) | Verify with `/opt/rocm/bin/rocminfo` only; the distro's 5.7 `libhsa-runtime64` shadows it |
| 3 | **librocdxg** (`rocdxg-roct` 1.2.2) | Downloaded automatically (GitHub Releases, falls back to the `ghfast.top` mirror, sha256 checked) | Offline: drop `rocdxg-roct_1.2.2_amd64.deb` into `/opt/debs/`; never symlink the system `libhsakmt.so.1` |
| 4 | Source v2.9.0 | `prepare.sh fetch` (codeberg, ~80 MB) | Extracted to `/opt/radiance29` |
| 5 | 8 patches (`0001–0008`) | Copied from `patches/` | 0001 hunk 4 and two 0002 hunks are applied by `deploy.sh` |
| 6 | Model container | `prepare.sh fetch` | IQ3R or IQ4R |
| 7 | `scripts/deploy.sh` | In this repo | Idempotent |
| 8 | Config | `configs/qwen4-iq3r-1m-df2.yaml` → `/opt/` | another container: change the `model` line |
| 9 | Start/stop scripts | Copy `scripts/*.sh` to `/opt/` | With `prefix-cache-save`, stop with `stop-radiance-graceful.sh` |
| 10 | `hipcc` stub | **Created by `deploy.sh`** | ROCm 7 dropped hipcc but CMake still looks for it |

**Pick a model (by VRAM)**: (repo ids resolve on `huggingface.co`; set `HF_ENDPOINT` if you use a mirror)

| Model | VRAM | Repo | Size |
|---|---|---|---|
| **IQ3R-V4 + DFlash2** | 20 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ3R-V4-DFlash2` | 36.1 GiB |
| MX2.8 + DFlash2 | **16 GB** | `davetha/Qwen4-35B-A3B-Radiance-MX2.8-DFlash2` | 35.3 GiB |
| Swift MX3.2 + DFlash2 | **20 GB** | `davetha/Swift-Qwen4-35B-A3B-Radiance-MX3.2-DFlash2` | 36.9 GiB |
| IQ4R-V4 + DFlash2 | 24 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4-DFlash2-MultilingualFix` | 39.9 GiB |
| IQ8R-V4 + DFlash2 (CPU Tail capable) | 24 GB VRAM + 64 GB RAM | `davetha/Swift-Qwen4-35B-A3B-Radiance-IQ8R-V4-DFlash2` | 54.2 GiB |
| IQ3R-V4 (MTP) | 20 GB | `rkcth/Qwen4-35B-A3B-Radiance-IQ3R-v4` | 36.7 GiB |
| IQ4R-V4 (MTP) | 24 GB | `davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4` | 39.8 GiB |

> The first five carry the DFlash2 drafter and need patch 0008; the last two use the container's own MTP head,
> so they do not depend on that kernel and are the safer choice. MX2.8 and Swift MX3.2 are tuned for 16 GB and
> 20 GB respectively. Both `Swift-` containers quantise `ukisai/Swift-Qwen4-35B-A3B`, a different base model.
> Everything except the default df2 has to be downloaded and wired into `model:` by hand.

### 2 Build

```bash
RAD_SRC=/opt/radiance29 RAD_PATCHES=/opt/radiance-patches bash scripts/deploy.sh all
```

`all` = patches + source edits + checks + build (~6 min on 32 cores). `fix`, `build`, `check` run the phases separately.
Environment: `RAD_SRC` / `RAD_PATCHES` / `RAD_BUILD` / `RAD_GPU` (`gfx1100`) / `ROCM` / `JOBS`.

| Change | File | Why |
|---|---|---|
| 0001 (4/5 auto) + hunk 4 | `core/device/aql.cpp` | Required: no DXG, kernargs in pinned host memory |
| 0002 + manual hunks | `aql.cpp`, `device.h`, `core/engine.cpp` | Preload runs at start; do **not** set `RADIANCE_NO_PRELOAD` (TROUBLESHOOT #31) |
| 0003 | `core/device/aql.cpp` | Required: no GPU virtual memory over DXG, pools carved whole |
| 0004 | `core/server/http.cpp` | Required: `SO_REUSEADDR`, or a restart hits TIME_WAIT |
| 0005 | `libr3d/r3d_rows.cpp` | Required: adds the `hc_write_read_bf16` device row |
| 0006 | `core/runtime/issue.cpp` | Debug, **skipped by default** (`RAD_DEBUG=1` to apply): `RADIANCE_TRACE_ISSUE=1` dispatch trace; syncing hides async races; zero cost when compiled in |
| 0007 | `core/place/planner.cpp` | Only needed with `ngram-placement: disk` |
| 0008 | `libr3d/r3dh_attn_window.hip`, `r3d_rows.cpp`, `r3d_plugin.h` | Only needed for the DFlash2 drafter: head_dim 128 / gqa 8 / int8-cache windowed attention |
| 0009 | `core/runtime/cputail.h` | `kCtFbFf` 384→512: lets tp 1's 512-wide experts pass the CPU-tail admission (only affects `RADIANCE_CPU_TAIL=1`; without it the tail reports `armed` yet takes nothing, with no log) |
| 0010 | `core/runtime/issue.cpp`, `core/device/aql.cpp` | Debug, **skipped by default** (`RAD_DEBUG=1` to apply): 8192-slot dispatch ring, dumped on the stuck-exit path; device-side stalls only, unverified |
| Source A | `libr3d/r3d_rows.cpp` | Required: accept the machine through `/dev/dxg` when there is no `/sys/class/kfd` |
| Source B | `core/place/planner.cpp` | Fallback: host-only, non-mappable weights pinned in the host pool |

Clang is mandatory (GCC cannot compile `abi/rad_builder.h`). Output: `build-clang/bin/radiance` (~171 MiB).

> **Chained launches are not supported** here: WSL has no `/dev/kfd`, so kernargs stay in host memory and the engine logs `chained launches: off`. Do not force it with `RADIANCE_AQL_HOST_CHAIN=1` (decode collapses to 45 tok/s).

### 3 Configuration

`configs/qwen4-iq3r-1m-df2.yaml` → `/opt/qwen4-iq3r-1m-df2.yaml` (same keys as the Chinese section above; the YAML block is language-neutral — see the code block in the Chinese section).

Measured (7900 XT, llama-benchy 0.4.0, cold requests, concurrency 1):

| Context | prefill | decode | VRAM |
|---|---:|---:|---:|
| 30k | 5,088 tok/s | 142.5 tok/s | 17.4 GiB |
| 500k | 3,642 tok/s | 105.7 tok/s | 17.4 GiB |
| empty context | 0.14 s TTFT | 160.8 tok/s | — |

Key knobs: `kv-resident` must equal `max-model-len` for fully resident KV (streaming is slower and cannot be cached offline); `kv-cache-dtype: i4r` is 6.4 GiB for 1M; `host-pool-mib: 12288` holds the experts that do not fit; `gpu-headroom-mib: 1024` is desktop headroom; `checkpoint-slots: 32` plus `prefix-cache-mib`/`prefix-cache-save` keep multi-turn context across turns and restarts; chunk size pairs with `checkpoint-interval` and `max-model-len` (4096 needs `checkpoint-interval: 4096` and a ≤512K window; 8192 needs interval 8192 and ≤256K; 1M stays at 2048 — QSA plane limit; `prefill-span: 2` allows 4096 at 1M at an arena cost); `num-speculative-tokens: 3` for short context, `7` is fine on long context (only 1/3/7 are legal; 2 fails to start); `ngram-placement: disk` keeps the 19 GiB PLE table on SSD.

Prefix-cache facts (32k conversation): save `1.20 GiB in 1.6 s` on graceful exit, load `0.4 s` on the next start, then `ttft 8.55s → 1.31s` for the same prompt.

### CPU-tail (optional)

`RADIANCE_CPU_TAIL=1` turns it on: the CPU computes the experts that sit in the host pool instead of moving them over PCIe. It applies to **rotated int8 experts** (the IQ8R kind) only — trellis (IQ3R) is not eligible. The host must have AVX-512 F/BW/VNNI or AVX2+FMA+AVX-VNNI; otherwise the tail logs one line at start and stays off. On a single rank (tp 1) it also needs **patch 0009**, without which the 512-wide experts fail the admission and the tail takes nothing.

IQ8R + 512K window + chunk 4096 (`configs/swift-iq8r-512k-c4096.yaml`), measured on a 20 GB card with llama-benchy (`pp512`/`tg256`, `--no-cache`, depth 0 and 30k with 3 runs, 500k with 1 run):

| case | CPU-tail on | CPU-tail off |
|---|---:|---:|
| 0-ctx tg256 | **69.8 t/s** | 51.8 t/s |
| 30k prefill | **1,717 t/s** | 1,653 t/s |
| 30k decode | **59.3 t/s** | 40.6 t/s |
| 500K prefill | **1,631 t/s** | 1,497 t/s |
| 500K decode | **54.1 t/s** | 30.8 t/s |

Chunk 4096 also needs `checkpoint-interval: 4096` (otherwise the default 2048 caps it); 512K is the largest window chunk 4096 can pass the QSA score plane limit (chunk × ctx/4 ≤ 2 GiB) with.

| Variable | Default | Effect |
|---|---|---|
| `RADIANCE_CPU_TAIL` | off | `1` turns it on |
| `RADIANCE_CPU_TAIL_THREADS` | 7 | workers per rank; on the 7950X 12–24 are flat (about 11% over 7), ≥31 drops below 10 t/s |
| `RADIANCE_CPU_TAIL_CPU0` | top core of the rank's CCD | first CPU to pin to; rank r uses `CPU0 + r*threads` |
| `RADIANCE_CPU_TAIL_CORES` | — | hybrid Intel: `p` pins to the P-cores (E-cores by default) |
| `RADIANCE_CPU_TAIL_MAX` | all | CPU jobs per layer at most |
| `RADIANCE_CPU_TAIL_CHECK` | off | the card computes too and the merge compares by value (debug, slow) |
| `RADIANCE_CPU_TAIL_WATCHDOG_MS` | 2000 | merge wait before the card recomputes |
| `RADIANCE_CPU_TAIL_MAX_TIMEOUTS` | 3 | events before the tail switches off |
| `RADIANCE_CPU_TAIL_IDLE_MS` | 50 | idle time before the workers sleep |
| `RADIANCE_CPU_TAIL_ISA` | auto | `avx2` / `avx512` forces the ISA |
| `RADIANCE_CPU_TAIL_TEST_STALL` / `_AFTER` | off | stalls the workers once at that layer to prove the watchdog path |

### 4 Start and stop

```bash
export RADIANCE_HOME=/opt/radiance29/build-clang/radiance_home
export HSA_ENABLE_DXG_DETECTION=1 RADIANCE_DXG=1
cd /opt/radiance29
setsid ./build-clang/bin/radiance --config /opt/qwen4-iq3r-1m-df2.yaml >> /opt/logs/radiance.log 2>&1 < /dev/null &
```

Ready in ~40 s. All kernel modules preload at start (`device: N kernel(s) loaded ahead of the first request`; 3955 in 244 ms on the 2.9.0 build). Do **not** set `RADIANCE_NO_PRELOAD`: disabling it makes modules load lazily while kernels run and hangs the queue. The engine accepts **`--config` only**; every other option must live in the YAML.

| Script | Behaviour | When |
|---|---|---|
| `run-radiance.sh` | Foreground: lock, wait, warm-up | Debugging |
| `start-radiance-bg.sh` | Background start | Daily use |
| `stop-radiance.sh` | SIGTERM, waits ≤60 s for the cache write, then SIGKILL | Daily stop (`STOP_GRACE=2` restores the old quick kill) |
| `stop-radiance-graceful.sh` | Waits for a clean exit (≤180 s) | **Required with `prefix-cache-save`** |

**Desktop launchers** (`windows/`, installed to `%USERPROFILE%\Radiance\` with desktop shortcuts):

| File | What it does |
|---|---|
| `radiance-start.cmd` / `radiance-start.ps1` | Double-click to start; the window shows `[38s] ready qwen4-iq3r`, the VRAM line and the cache-load line |
| `radiance-stop.cmd` / `radiance-stop.ps1` | Double-click to stop; shows the cache write and the archive size |
| `radiance-start.ps1 -WatchOnly` | Watch only: the DSH plugin pops this same window when it autostarts the engine |

> The stop must wait for the cache write. Measured: a 270k-token conversation saves 2.6 GB in 7 s;
> the old 2-second kill left a `prefix-cache.bin.tmp` and the next start was still cold.

### 5 DSH integration

Under `llm-pi-ai` in `~/.dsh/profiles/desktop/cordis.patch.yml`, use the provider block shown in the Chinese section (`baseURL: http://127.0.0.1:8000/v1`, `apiKeyEnv: RADIANCE_API_KEY`, model id `qwen4-iq3r`, `input: [text, image]`).

### 6 Acceptance

```bash
CONFIG=/opt/qwen4-iq3r-1m-df2.yaml bash scripts/verify.sh
# expect: ready / model=... max_model_len=1048576 image=True / text 1 token / all passed
```

### Appendix A: Image recognition

The container ships a vision tower; `/v1/models` reports `capabilities.image = true`, and images go through the OpenAI-compatible `image_url` part (base64 data URL).

```bash
IMAGE=/path/to.png bash scripts/verify.sh        # end-to-end vision check
```

Use the same Python payload shown in the Chinese appendix (text part + `image_url` part with `data:image/png;base64,...`).

Both options (`mm-max-patches`, `vision-tower-placement`) are in the §3 table above; they are not repeated here.

Bigger images mean more patches and slower prefill; OCR accuracy is bounded by quantization, so avoid tiny fonts. If vision OOMs, check `host-pool-mib` first — it is usually not the tower's fault.
