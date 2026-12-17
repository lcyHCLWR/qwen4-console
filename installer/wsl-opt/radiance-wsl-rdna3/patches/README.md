# 补丁说明 / Patch notes

0001–0004 取自 **[bruns20/radiance-wsl](https://github.com/bruns20/radiance-wsl)**（非官方 WSL2 移植项目），
其中 0001/0002 是 godzillakong 在 [codeberg #341](https://codeberg.org/StillDeadcode/radiance/issues/341) 的工作，
0003/0004 由 bruns20 完成；0005–0010 为本仓库所写。
Patches 0001–0004 come from [bruns20/radiance-wsl](https://github.com/bruns20/radiance-wsl); 0001/0002 are
godzillakong's work from [codeberg #341](https://codeberg.org/StillDeadcode/radiance/issues/341), 0003/0004 are
bruns20's. 0005–0010 were written for this repository.

按编号顺序打；`scripts/deploy.sh` 会自动处理打不上的 hunk（见下表"备注"）。
Apply in numeric order. `scripts/deploy.sh` fills in the hunks that no longer apply (see "Notes").

| # | 触及文件 | 作用 | 来源 | 备注 |
|---|---|---|---|---|
| 0001 | `core/device/aql.cpp` 等 | 无 `/dev/kfd` 也能跑（DXG 路径、信号轮询） | bruns20/radiance-wsl · codeberg #341 · godzillakong | hunk 4 打不上，由 `deploy.sh` 补 |
| 0002 | `aql.cpp`、`device.h`、`engine.cpp` | 空闲时预载全部 kernel module | bruns20/radiance-wsl · codeberg #341 · godzillakong | `device.h` / `engine.cpp` 由脚本补。**不要设 `RADIANCE_NO_PRELOAD`**：2026-12-14 实测 2.9.0 构建预载 3955 kernel / 244 ms 正常；关掉预载则模块在运行中的 kernel 底下懒加载，WSL2/DXG 下挂死队列（gdb：rank 线程卡 `module_load`，step 线程等 `RankBarrier`） |
| 0003 | `core/device/aql.cpp` | DXG 无 GPU 虚拟内存，池整体 carve | bruns20/radiance-wsl · codeberg #341 | — |
| 0004 | `core/server/http.cpp` | `SO_REUSEADDR`，重启不撞 TIME_WAIT | bruns20/radiance-wsl · codeberg #341 | — |
| 0005 | `libr3d/r3d_rows.cpp` | 补 `hc_write_read_bf16` 设备行（bf16 容器的 hyper-connection 算子） | 本仓库 | — |
| 0006 | `core/runtime/issue.cpp` | `RADIANCE_TRACE_ISSUE=1` 时的派发追踪 | 本仓库 | 调试用、**默认不装**（`deploy.sh` 跳过；`RAD_DEBUG=1` 才打）。每次派发后同步，会隐藏异步竞态；已编译时零开销 |
| 0007 | `core/place/planner.cpp` | `ngram-placement: disk` 时给 PLE 表保留 host 域 | 本仓库 | 只用 `disk` 才需要 |
| 0008 | `libr3d/r3dh_attn_window.hip`、`r3d_rows.cpp`、`r3d_plugin.h` | 补 head_dim 128 / gqa 8 / int8 缓存的窗口注意力 | 本仓库 | 只有用 DFlash2 草稿头才需要；不装则是不带 kernel 的一档 |
| 0009 | `core/runtime/cputail.h` | `kCtFbFf` 384→512：让单卡 tp 1 的 512 宽专家进得了 CPU-tail 的准入 | 本仓库 | 不改则 tail 只报 `armed`、一层都不接管，且日志无提示；只影响 `RADIANCE_CPU_TAIL=1` |
| 0010 | `core/runtime/issue.cpp`、`core/device/aql.cpp` | 8192 条派发环形缓冲（无同步），stuck-exit 前 dump | 本仓库 | 调试用、**默认不装**（`deploy.sh` 跳过；`RAD_DEBUG=1` 才打）。只覆盖设备侧 stall，尚未验证；host 侧互等走不到这条路径 |

**不要设 `RADIANCE_NO_PRELOAD`。** 2.9.0 + 本仓库补丁下预载正常（3955 kernel / 244 ms）；关掉预载会退化成运行中懒加载，在 WSL2/DXG 上挂死队列（gdb：rank 线程卡在 `module_load`，step 线程等 `RankBarrier`）。
"预载崩在 `bundle_code_object`" 只对旧构建成立，已作废。
Do **not** set `RADIANCE_NO_PRELOAD`. Preload is fine on 2.9.0 + this repo's patches (3955 kernels in 244 ms); disabling it makes modules load lazily while kernels run, which hangs the queue under WSL2/DXG. The `bundle_code_object` crash note is obsolete.
