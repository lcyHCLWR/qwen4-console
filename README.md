# Qwen4 调试台（qwen4-console）

左侧边栏的中文调试面板，管理 WSL 里 Radiance 2.9 后端部署的两个 Qwen4-35B-A3B 模型
（`qwen4-iq4r-uncensored` 512K/i6r 与 `qwen4-iq3r-uncensored-df2` 1M/i4r）。

## 功能

- **Radiance 服务**：运行状态（版本、驻留模型、KV 占用、prefill/decode 吞吐、显卡显存），
  一键启动/停止（停止即卸载所有已加载模型）；每张模型卡手动「加载此模型」或「卸载此模型」
  （单实例：加载前需先卸载已驻留的模型；卸载 = 优雅停止，等前缀缓存存档，最长 3 分钟）。
- **每模型设置**：上下文长度（自由填写）、KV 全驻 tokens（未手动改时跟随上下文）、
  并发数量（max-num-seqs，驻留时可热调）、草稿 tokens（num-speculative-tokens 投机解码，0=关闭）、
  输出上限（provider 配置 maxTokens，单次回复最多生成多少 tokens）、
  专家钉扎池（host-pool-mib，锁在内存里给显卡直读的专家权重，0=不用池）、
  前缀缓存宿主层（prefix-cache-mib，已完结会话 KV 钉在主机内存的档位，越大重载后首句命中越多越快）、
  视觉识别模型加载位置（vision-tower-placement：ram = 钉扎宿主池原地读 / vram = 放显卡；枚举经引擎二进制实锤）、
  采样五项（温度 temp / top-p / top-k / min-p / 重复惩罚 repetition-penalty）：
  写进引擎 yaml 作为该模型的默认采样（请求没显式设置时用，重启引擎后生效）；
  DSH 聊天吃这些默认值；调试台的「测试请求」会带上当前表单里的值立即生效；
  API 客户端（酒馆等）各自面板自带、逐请求覆盖；
- **一键安装 / 环境检测**（v1.1.0 起）：插件自带安装器（`installer/` 文件夹）。
  点「检测缺失」检查 WSL、ROCm、Radiance 源码与引擎、两个模型、Windows 启停脚本、DSH provider；
  缺了就点「下载并安装缺失项」——会请求管理员权限并打开安装器窗口（首次问下载目录/安装目录，
  之后自动下载、校验 SHA256、编译、写 WSL 配置，断点续装；需要重启时登录后自动续装）。
  安装状态/日志写到 `%USERPROFILE%\.dsh\qwen4-console\`（install-state.json / install.log）。
  安装器随插件自带（`installer/`），不依赖外部包；装好 DSH 后在「安装插件 → 仓库地址」填本仓库
  （或下载 Release 的 zip/tar.gz 解压后用「本地目录路径」）装上即可。
  KV 字段下实时显示「当前配置 KV ≈ X GiB」估算；
- **日志来源选择**（v1.1.7 起）：调试台的日志框可在「安装日志」和「服务日志（Radiance）」之间手动切换；
  服务日志显示引擎日志末尾 200 行，每 2 秒自动刷新（也可手动刷新），选择会被浏览器记住；
  后端只读日志文件末尾 512 KiB，WSL 未运行时不会读取或唤醒 WSL；
- **加载失败诊断**：引擎 150 秒没起来自动弹诊断卡——当前 KV 估算、机器内存/显存、
  带数字的降参数建议（换低档量化省几 GiB、驻留砍半省几 GiB、池子调大多少）+ 引擎日志尾部；
- **服务卡统计口径**：预填充/解码 = 最近一次完成请求的实测值（非全程均值），
  空闲时残留显示最近一次的速度与 KV 占用（不归零）；显存 = 占用/总量；
  内存双口径：整机（任务管理器口径）+ WSL 虚拟机内；
  生成期间预填充/解码标签旁有小圆圈旋转（steps 计数器差值区分两阶段，纯 CSS 动画零开销）；
- **轮询节奏**：加载期间与有请求在飞时 1 秒轮询，其余时间零定时器（点刷新才读）；
  服务卡含引擎前缀命中率（累计口径，区别于 DSH 的 usage 口径）；
- **进度条（v1.1.9 起，全部操作统一）**：宿主任务进度驱动 —— 每个阶段有完成信号
  （WSL 在跑 / 引擎 /health / 模型驻留），按顺序锁存、进度不倒退；阶段内按预估时间加权推进，
  卸载/切换的存档阶段还叠加 prefix-cache 归档文件的实际增长，百分比比纯计时准。
  阶段标签：启动 WSL 虚拟机 / 拉起引擎 / 加载模型（权重 + KV）/ 保存缓存并退出；
  带百分比与已用秒数，忙时每秒刷新、完成即消失；
  模型卡 = 加载/卸载/切换模型；服务卡 = 启动/停止 Radiance、启动/关闭 WSL；
  单实例切换 = 停旧（等存档）→ 拉新引擎 → 装新权重，三个阶段的进度都可见；
- **冷启动提示**：有请求在飞且本轮前缀命中 <50%（引擎重启后缓存清零）时，
  服务卡提示「冷启动预填充」——首 token 慢几十秒是正常账，不是卡死；
- **启动 WSL / 关闭 WSL** 两键（服务卡）：启动 = 拉虚拟机+引擎（已运行直接返回）；关闭 = `wsl --shutdown`
  虚拟机与引擎一起停（优雅存档用「停止服务」）——mirrored 等 WSL 层配置随 WSL 启动生效；
- **权重分布账本卡**：空条 = 内存+显存总额，蓝段 = 显存占用、绿段 = 内存占用（含钉扎池与 WSL）；
  硬盘行 = 盘上全部模型文件的总占用（两份 .rad 合计的 stat）；
- **API 接入卡**：本机 / 局域网两个 Base URL **互斥开关**（选中的写进 DSH provider 的 baseURL），
  各带一键复制；端点与格式：`/v1/chat/completions`（OpenAI 兼容 Chat Completions，
  `stream: true` 即 SSE 流式，思考在 reasoning_content）、`/v1/completions`（OpenAI 兼容老式
  Text Completions）、`/v1/models`（模型列表）；
  KV 缓存量化（i4r→i6r→fp8→i8→bf16 按位宽从低到高，
  i4r ≈ Q4、i6r ≈ Q5–Q6）、思考开关与思考强度（minimal→low→high→xhigh），
  并发真实测试请求验证思考效果。
- **应用与还原**：设置写回 `/opt/*.yaml`（保留注释的行内替换），并同步 DSH 界面显示的
  上下文长度（provider 配置里的 `contextWindow`）；可选重启生效；
  单模型「还原」与全局「全部还原」回到默认参数（2026-12-16 调定：512K/i6r 与 1M/i4r）；
  表单改动自动保存，跨会话保留；可复制/导出 YAML。

## 文件位置

- 配置：`\\wsl.localhost\Ubuntu-24.04\opt\qwen4-uncensored-iq4r.yaml`、
  `\\wsl.localhost\Ubuntu-24.04\opt\qwen4-uncensored-iq3r-df2.yaml`
- 启停脚本：`C:\Users\Administrator\Radiance\`（页面直接调用 WSL 内的
  `start-radiance-bg.sh` / `stop-radiance-graceful.sh`）
- 页面状态：`~/.dsh/qwen4-console/state.json`

## 限制

- 单实例锁：两个模型不能同时驻留，切换需重启引擎（约 40–60 秒加载）。
- 思考开关/强度通过 `chat_template_kwargs.enable_thinking` 与 `reasoning_effort`
  按请求生效，页面保存其作为该模型的默认测试设置。
