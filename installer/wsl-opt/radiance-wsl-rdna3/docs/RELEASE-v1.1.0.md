DFlash2 版本：给 gfx1100 补上草稿头缺的那个注意力 kernel，长上下文 decode 提升 33–58%；
速度表改成按场景给指标（空上下文看首字，带上下文看 prefill）。

## 包含

- **补丁 0008**：`libr3d` 的窗口注意力补上 `head_dim 128 / gqa 8 / int8 缓存` 这一档。
  DFlash2 的草稿头（16 query heads over 2，window 2048）就是这个形状；此前 gfx1100 没有对应
  kernel，引擎直接拒绝启动（`attn_paged ... resolved to no kernel`）。
- **`configs/qwen4-iq3r-1m-df2.yaml`**：DFlash2 + i4r KV + 1M 上下文，现在是默认配置。
- **视觉塔默认放主机内存**（`vision-tower-placement: ram`）：省 852 MiB 显存给专家，30k decode +9.8%、prefill +8.8%；识图仍正常。
- **README 速度表重写**：空上下文给 TTFT，30k / 500k 给 prefill 速率，并注明"必须用冷请求测"。
- `scripts/prepare.sh` 支持 `MODEL=df2`（默认）/ `mx28` / `iq3r` / `iq4r` / `none`。

## 实测（RX 7900 XT 20 GB，[llama-benchy](https://github.com/eugr/llama-benchy) 0.4.0，单并发）

| 指标 | Radiance + IQ3R（DFlash2） | Strata（UD-IQ4_XS） |
|---|---:|---:|
| 首字 TTFT（空上下文） | **0.14 s** | 0.96 s |
| decode 256（空上下文） | **160.8 t/s** | 101.8 t/s |
| prefill（30k 上下文） | **5,088 t/s** | 1,333 t/s |
| decode 256（30k） | **142.5 t/s** | 106.8 t/s |
| prefill（500k 上下文） | **3,642 t/s** | 1,237 t/s |
| decode 256（500k） | **105.7 t/s** | 72.5 t/s |

**DFlash2 主要赚的是长上下文的 decode**；短上下文收益小。

## 已知取舍

- **i8 KV** 会把专家挤到只剩约 702 MiB，实测速度与 i4r 在噪声内；默认仍用 i4r。
- **4096 分块**只在 ≤256k 上下文时放得下（QSA plane 限制），收益 +6~9%。
- DFlash2 容器（37 GB）不随仓库分发，从 Hugging Face 的
  `davetha/Qwen4-35B-A3B-Radiance-IQ3R-V4-DFlash2` 取。

## 其他

- `scripts/stop-radiance.sh` 等最多 60 秒写缓存（旧版 2 秒强杀会把 200k 级存档截断成 `.tmp`）。
- `windows/` 下的起停窗口脚本带进度和就绪提示，`-WatchOnly` 供 DSH 自动启动使用。
- 推理档位：引擎只接受 `low` / `high` / `xhigh`（`none`、`minimal` 关闭思考）；没有 `medium`。

---

The DFlash2 release: the attention kernel the drafter was missing now exists for gfx1100, so
long-context decode gains 33-58%. The speed table now reports TTFT where the context is empty and
prefill rate where it is not.

## What is included

- **Patch 0008**: adds the `head_dim 128 / gqa 8 / int8 cache` band to `libr3d`'s windowed attention.
  That is the DFlash2 drafter's shape (16 query heads over 2, window 2048); gfx1100 had no kernel for
  it, so the engine refused to start (`attn_paged ... resolved to no kernel`).
- **`configs/qwen4-iq3r-1m-df2.yaml`**: DFlash2 + i4r KV + 1M context. This is the default now.
- **The vision tower sits in host RAM by default** (`vision-tower-placement: ram`): frees 852 MiB of VRAM for the experts (30k decode +9.8%, prefill +8.8%); image input still works.
- **README speed table rewritten**: TTFT for the empty context, prefill rate at 30k / 500k, plus a
  note that prefill has to be measured on a cold request.
- `scripts/prepare.sh` accepts `MODEL=df2` (default) / `mx28` / `iq3r` / `iq4r` / `none`.

## Measured (RX 7900 XT 20 GB, [llama-benchy](https://github.com/eugr/llama-benchy) 0.4.0, concurrency 1)

| Metric | Radiance + IQ3R (DFlash2) | Strata (UD-IQ4_XS) |
|---|---:|---:|
| Time to first token (empty context) | **0.14 s** | 0.96 s |
| decode 256 (empty context) | **160.8 t/s** | 101.8 t/s |
| prefill (30k context) | **5,088 t/s** | 1,333 t/s |
| decode 256 (30k) | **142.5 t/s** | 106.8 t/s |
| prefill (500k context) | **3,642 t/s** | 1,237 t/s |
| decode 256 (500k) | **105.7 t/s** | 72.5 t/s |

**DFlash2 mostly buys long-context decode**; the short-context gain is small.

## Trade-offs

- **i8 KV** leaves the experts only about 702 MiB and measured the same speed as i4r within noise; the default stays i4r.
- **4096-token chunks** only fit at ≤256k context (QSA plane limit) and gain 6-9%.
- The DFlash2 container (37 GB) is not shipped here; fetch it from Hugging Face's
  `davetha/Qwen4-35B-A3B-Radiance-IQ3R-V4-DFlash2`.

## Other changes

- `scripts/stop-radiance.sh` and friends wait up to 60 s for the cache write (the old 2-second kill
  truncated 200k-class saves into a `.tmp`).
- The `windows/` start/stop windows show progress and readiness; `-WatchOnly` is what DSH uses for
  autostart.
- Reasoning levels: the engine accepts `low` / `high` / `xhigh` (`none` and `minimal` turn thinking
  off); there is no `medium`.
