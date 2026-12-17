CPU-tail 版本：单卡 tp 1 的 512 宽专家终于能进 CPU-tail 的准入（补丁 0009），高上下文 decode 提升 60–90%；
新增 IQ8R 的 512K + 4096 分块推荐配置。

## 包含

- **补丁 0009**：`core/runtime/cputail.h` 的 `kCtFbFf` 384→512。`Ctx::ct_post` 用每个 rank 的
  专家宽度（`n_ff_exp`，单卡 512）比这个常量，单卡下 512 > 384 → 每层直接 `return 0`，
  tail 报 `armed` 却一层都不接管，而且**没有任何日志**。修好后：

  | 场景 | tail 关 | tail 开 | 变化 |
  |---|---:|---:|---:|
  | 512K/4096，0 ctx tg256 | 51.8 | 69.8 | +35% |
  | 512K/4096，30k decode | 40.6 | 59.3 | +46% |
  | 512K/4096，500K decode | 30.8 | 54.1 | +76% |

  （llama-benchy 口径：`pp512`/`tg256`，depth 0/30k ×3、500k ×1，`--no-cache`。）

- IQ8R 容器仓库（CPU-tail必须搭配int8量化容器）：`davetha/Swift-Qwen4-35B-A3B-Radiance-IQ8R-V4-DFlash2`（58,201,735,168 B；sha256 `4de8b25e…2cbe5e`），解压到 `/opt/models/swift-qwen4-35b-a3b-iq8r-v4-df2.rad`。
- **补丁 0010**：8192 条派发环形缓冲（无同步），stuck-exit 前 dump。**默认不装**，`RAD_DEBUG=1` 才打。
- **`scripts/deploy.sh`**：默认补丁集改为 0001–0005 + 0007–0009；0006（`RADIANCE_TRACE_ISSUE`）
  和 0010 归到 `RAD_DEBUG=1`；新增 0009 的检查。
- 8GB/16GB 显存的卡不适用 512K/4096 档（KV 与 experts 放不下），仍用 IQ3R 1M 配置。

---

The CPU-tail release: the 512-wide experts of a single-rank (tp 1) deployment finally pass CPU-tail's
admission (patch 0009), lifting high-context decode by 60-90%; an IQ8R configuration for
512K + 4096-token chunks is added.

## What is included

- **Patch 0009**: `kCtFbFf` 384→512 in `core/runtime/cputail.h`. `Ctx::ct_post` compares the per-rank
  expert width (`n_ff_exp`, 512 at tp 1) against that constant; with 512 > 384 every layer returned 0,
  the tail reported `armed` yet took nothing, with **no log line**. After the fix:

  | case | tail off | tail on | change |
  |---|---:|---:|---:|
  | 512K/4096, 0-ctx tg256 | 51.8 | 69.8 | +35% |
  | 512K/4096, 30k decode | 40.6 | 59.3 | +46% |
  | 512K/4096, 500K decode | 30.8 | 54.1 | +76% |

  (llama-benchy: `pp512`/`tg256`, depth 0/30k ×3, 500k ×1, `--no-cache`.)

- IQ8R container repository (CPU-tail requires an int8-quantized container):
  `davetha/Swift-Qwen4-35B-A3B-Radiance-IQ8R-V4-DFlash2` (58,201,735,168 B; sha256 `4de8b25e…2cbe5e`),
  unpacked to `/opt/models/swift-qwen4-35b-a3b-iq8r-v4-df2.rad`.
- **Patch 0010**: an 8192-slot dispatch ring (no synchronisation), dumped before the stuck-exit.
  **Off by default**; apply it with `RAD_DEBUG=1`.
- **`scripts/deploy.sh`**: the default patch set is now 0001–0005 + 0007–0009; 0006
  (`RADIANCE_TRACE_ISSUE`) and 0010 went behind `RAD_DEBUG=1`; a 0009 check was added.
- 8/16 GB cards cannot hold the 512K/4096 setting; keep the IQ3R 1M config there.
