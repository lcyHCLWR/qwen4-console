/**
 * Client half of the `qwen4-console` bundle — 「Qwen4 调试台」.
 *
 * 左侧边栏一个全局面板入口（sidebar.panellist）+ 一个主面板页（main 槽），
 * 中文界面，调试 WSL 里 Radiance 后端的两个 Qwen4 模型：
 *
 *   - 服务卡片：Radiance 运行状态（版本/驻留模型/KV 占用/吞吐/显卡），
 *     启动、停止、加载/切换模型（单实例：切换 = 停旧启新）；
 *   - 模型卡片：上下文长度（自由填写）、KV 全驻 tokens、并发数量、
 *     KV 缓存量化（i4r→i6r→fp8→i8→bf16 从低到高）、思考开关与思考强度
 *     （minimal→low→high→xhigh），以及真实测试请求；
 *   - 应用写回 yaml（保注释），可选重启生效；并发可热调；
 *   - 单模型「还原」与全局「全部还原」回到建台基线；复制/导出 YAML；
 *   - 表单改动自动保存到 ~/.dsh/qwen4-console/state.json，跨会话保留。
 *
 * 所有数据都走宿主私有路由 /_qwen4-console/*（同源 fetch）。
 */

window.__ModuleLoader__.load({
  id: 'qwen4-console',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'qwen4-console'
    const PANEL_ID = 'qwen4-console'
    const API = '/_qwen4-console'
    const POLL_MS_ACTIVE = 1000   // 「加载此模型」/ 有请求在飞期间：1 秒轮询状态；其他时间完全不轮询
    const SAVE_DEBOUNCE_MS = 700

    const DICT = {
      zh: {
        panel: 'Qwen4 调试台',
        title: 'Qwen4 调试台',
        subtitle: 'Radiance 后端 · 两个本地 Qwen4 模型',
        service: 'Radiance 服务',
        online: '运行中',
        offline: '已停止',
        version: '版本',
        uptime: '运行时长',
        residentTag: '驻留中',
        modelPick: '选择模型',
        modelPickHint: '一次只展开一个模型的设置：选中哪个就显示哪个（加载/卸载与全部参数都跟着切换）',
        offlineTag: '未驻留',
        unloadModel: '卸载此模型',
        unloaded: '模型已卸载，引擎已停止',
        stopUnloadHint: '停止即卸载所有已加载模型（单实例）；再加载需重新启动引擎',
        kvUsage: 'KV 占用',
        prefill: '预填充',
        decode: '解码',
        device: '显卡',
        vram: '显存',
        cacheHit: '前缀命中',
        mem: '内存',
        memWsl: '内存(WSL)',
        statsNote: '速度为最近一次完成请求的实测值；内存为整机占用（任务管理器口径），WSL 为虚拟机内占用',
        speedPrefill: '预填',
        speedBusy: '生成中',
        speedLast: '上次',
        speedLiveHint: 'Radiance 实时速度（约 1 秒窗口）',
        speedLastHint: '上一个请求的解码速度',
        phaseEngine: '拉起引擎',
        phaseModel: '加载模型（权重 + KV）',
        phaseSave: '保存缓存并退出',
        phaseFinish: '收尾',
        phaseWsl: '启动 WSL 虚拟机',
        phaseWslDown: '关闭 WSL 虚拟机',
        progElapsed: '已用 {s}s',
        coldPrefill: '冷启动预填充：本轮前缀命中 {pct}%，首 token 要等几十秒到一分钟（引擎重启后缓存清零）',
        memTitle: '权重分布（内存账本）',
        memVram: '显存',
        memRam: '内存',
        memDisk: '硬盘（模型文件）',
        memDiskTotal: '（{n} 个模型合计）',
        memHint: '空条 = 内存+显存总额；蓝段 = 显存占用，绿段 = 内存占用（含钉扎池与 WSL）',
        apiTitle: 'API 接入',
        apiBase: 'Base URL',
        apiChat: 'Chat Completions',
        apiModels: 'Models 列表',
        apiLan: '局域网（其他设备）',
        apiFmtChat: '/v1/chat/completions —— OpenAI 兼容 Chat Completions：stream: true 即 SSE 流式，思考内容在 reasoning_content 字段。',
        apiFmtComp: '/v1/completions —— OpenAI 兼容老式 Text Completions（prompt 式文本补全）。',
        apiFmtModels: '/v1/models —— OpenAI 兼容模型列表。',
        copyBtn: '复制',
        apiUse: '用这个',
        apiActive: '使用中',
        apiSet: 'Base URL 已切到 {u}（DSH provider 同步）',
        inFlight: '处理中',
        waiting: '排队',
        stopService: '停止 Radiance',
        startService: '启动 Radiance',
        startServiceHint: '只拉起引擎（WSL + Radiance），不加载模型；模型用下方各模型的「加载此模型」加载',
        engineNoModel: '引擎在线 · 无模型驻留',
        stopping: '正在停止（等缓存存档，最长 3 分钟）…',
        wslStart: '启动 WSL',
        wslStartHint: '只拉起 WSL 虚拟机，不启动 Radiance、不加载模型（已运行则直接返回）；mirrored 等 WSL 层配置随 WSL 启动生效',
        wslStartToast: '正在启动 WSL…',
        wslStarted: 'WSL 已启动',
        wslStopped: 'WSL 已关闭（Radiance 随之停止）',
        wslStop: '关闭 WSL',
        wslStopHint: 'wsl --shutdown：虚拟机与引擎一起停；想优雅存档再停引擎用左边的「停止服务」',
        wslStopToast: 'WSL 关闭中（引擎跟着停）…',
        starting: '正在启动，等待引擎就绪…',
        startElapsed: '{s}s',
        loadModel: '加载此模型',
        switchModel: '切换到此模型',
        switching: '正在切换…',
        loadAfterUnload: '单实例：先卸载已加载的模型，再加载这个',
        unloadingNow: '正在卸载 {name}…（等缓存存档，最长 3 分钟）',
        loadingNow: '正在加载 {name}…（约 1 分钟）',
        loadedNow: '{name} 加载完成',
        unloading: '卸载中…',
        loading: '加载中…',
        loadTimeout: '加载超时，请点「刷新」查看服务状态',
        context: '上下文长度',
        unitTokens: 'tokens',
        contextHint: '自由填写，最大 {max}（1M 训练上下文）',
        kvResident: 'KV 全驻 tokens',
        kvResidentHint: '常驻显存的 KV token 数；不手动改时自动跟随上下文',
        concurrency: '并发数量',
        concurrencyHint: 'max-num-seqs（{min}–{max}），改动需重启生效',
        hotConcurrency: '立即热调',
        hotDone: '并发已热调到 {n}',
        draft: '草稿 tokens',
        draftHint: 'num-speculative-tokens · 投机解码草稿长度（{min}–{max}），0 = 关闭，改动需重启生效',
        maxOut: '输出上限',
        maxOutHint: '单次回复最多生成多少 tokens（{min}–{max}），改动后对新会话生效',
        hostPool: '专家钉扎池',
        hostPoolHint: 'host-pool-mib · 锁在内存里给显卡直读的专家权重（MiB，{min}–{max}），0 = 不用池，改动需重启生效',
        prefixCache: '前缀缓存宿主层',
        prefixCacheHint: 'prefix-cache-mib · 已完结会话 KV 钉在主机内存的档位（MiB，{min}–{max}）；越大重载后首句命中越多、越快，但越吃内存；改动需重启生效',

        kvEstHint: '当前配置 KV ≈ {gib} GiB',
        diagTitle: '模型没加载成功',
        diagBody: '引擎等了 {s} 秒还没就绪，多半是参数超过了这台机器装得下的上限。',
        diagKv: '当前 KV：{res} tokens × {dtype} ≈ {gib} GiB',
        diagMachine: '机器：内存 {ram} GB',
        diagMachineGpu: ' · 显卡 {gpu}（{vram} GB 显存）',
        diagHints: '按收益从高到低试（改完点该模型的「加载此模型」）：',
        diagH1: '① KV 量化换低一档：{from} → {to}，省约 {save} GiB',
        diagH2: '② KV 全驻砍半：{res} → {half}，省约 {save} GiB',
        diagH3: '③ 钉扎池调大：{pool} → {pool2} MiB，更多专家走内存（吃机器内存）',
        diagH4: '④ 上下文调低：{ctx} → {half}',
        diagLog: '引擎日志（尾部）：',
        diagNoLog: '（还没有日志）',
        kvDtype: 'KV 缓存量化',
        visionTower: '视觉识别模型加载位置',
        visionTowerHint: '视觉编码器塔共 36 个单元、约 0.8 G。ram = 这 0.8 G 放内存钉扎池里、显卡用时原地读（不占显存，默认）；vram = 搬进显卡（吃掉 0.8 G 显存，读更快）。占显存与否就这 0.8 G 的差别',
        visionTowerRam: 'ram（宿主池）',
        visionTowerVram: 'vram（显卡）',
        kvHint: '按位宽从低到高：i4r ≈ Q4，i6r ≈ Q5–Q6',
        kvI4r: 'i4r · 旋转 4-bit（最省显存）',
        kvI6r: 'i6r · 旋转 6-bit',
        kvFp8: 'fp8 · 8-bit 浮点',
        kvI8: 'i8 · 8-bit 整数',
        kvBf16: 'bf16 · 16-bit（最高质量）',
        thinking: '思考',
        thinkingOn: '开启思考',
        thinkingOff: '关闭思考',
        effort: '思考强度',
        effortHint: '从低到高：minimal → low → high → xhigh',
        temperature: '温度',
        temperatureHint: 'temperature · 采样随机性：越低越稳定保守，越高越发散、有创意（0–2，默认 1.0）；写进 yaml 作为后端默认值，重启引擎后生效',
        topP: 'Top-P',
        topPHint: 'top_p · 核采样：只保留累计概率达到该比例的候选词，砍掉长尾（0–1，默认 0.95）；写进 yaml 作为后端默认值，重启引擎后生效',
        topK: 'Top-K',
        topKHint: 'top_k · 只保留概率最高的 K 个候选词（0 = 默认 1024，即不限制；默认 20）；写进 yaml 作为后端默认值，重启引擎后生效',
        minP: 'Min-P',
        minPHint: 'min_p · 丢弃概率低于“最高概率 × 该值”的候选（0 = 关闭，默认 0）；写进 yaml 作为后端默认值，重启引擎后生效',
        repetitionPenalty: '重复惩罚',
        repetitionPenaltyHint: 'repetition_penalty · >1 时惩罚刚说过的词，防止车轱辘话（常用 1.05–1.15，默认 1.0 = 关闭；回看最近 64 个 token）；写进 yaml 作为后端默认值，重启引擎后生效',
        efMinimal: 'minimal · 最低',
        efLow: 'low · 低',
        efHigh: 'high · 高',
        efXhigh: 'xhigh · 最高',
        test: '测试请求',
        testRunning: '请求中…',
        testPrompt: '测试提示词',
        testResult: '思考 {r} 字 · 回答 {c} 字 · {tok} tokens · {ms} ms',
        testNoReasoning: '本次没有返回思考内容',
        apply: '应用设置',
        applyRestart: '应用并重启',
        applying: '正在应用…',
        restore: '还原',
        restored: '已还原为最初设置（未应用，点「应用设置」写回）',
        restoreAll: '全部还原',
        restoredAll: '两个模型都已还原为最初设置（未应用）',
        copyYaml: '复制 YAML',
        copied: 'YAML 已复制',
        exportYaml: '导出 YAML',
        dirty: '有未应用的修改',
        clean: '与配置一致',
        configFile: '配置',
        modelFile: '权重',
        refresh: '刷新',
        restartNeeded: '需重启生效',
        offlineNote: 'Radiance 未运行，改动将在下次启动时生效',
        error: '出错了',
        savedOk: '已保存',
        applyOk: '已写回配置',
        noYaml: '读不到配置文件',
        thinkingNote: '思考开关与强度用于测试请求，并作为该模型的默认思考设置保存',
        installTitle: '一键安装 / 环境检测',
        installDesc: '检测本机是否装好 WSL、ROCm、Radiance 源码与引擎、两个模型、Windows 启停脚本和 DSH 模型接入；缺了可以一键下载安装（需要联网、管理员权限，装 WSL 时可能要重启）。',
        installDetect: '检测缺失',
        installChecking: '检测中…',
        installGo: '下载并安装缺失项',
        installConfirm: '将下载并安装缺失的组件（两个模型约 80 GB，需联网；会请求管理员权限；装 WSL 时可能要重启电脑）。继续？',
        installYes: '继续安装',
        installCancel: '取消',
        installStarted: '已启动安装器（新窗口），进度会显示在下方',
        installAlready: '安装器已在运行',
        installNoMissing: '全部就绪',
        installMissing: '缺失 {n} 项',
        installRunning: '安装中',
        installReboot: '需要重启电脑：登录后会自动续装（也可以重新点安装）',
        installLog: '安装日志',
        logSource: '日志来源',
        logServer: '服务日志（Radiance）',
        logInstallEmpty: '还没有安装日志',
        logServerEmpty: '还没有服务日志（Radiance 还没启动过）',
        logWslOff: 'WSL 未运行，读不到服务日志',
        logReadFailed: '读取服务日志失败',
        logAutoRefresh: '每 2 秒自动刷新',
        installInstallerMissing: '插件里缺少 installer 文件夹，无法自动安装',
        instNeedWsl: 'WSL 还没装：其余项按全新安装处理（检测以 WSL 能启动为前提）。',
        inst_wsl: 'WSL 与 Ubuntu-24.04',
        inst_wslFiles: 'WSL 侧脚本与配置',
        inst_rocm: 'ROCm 7.2.4',
        inst_source: 'Radiance 源码',
        inst_engine: 'Radiance 引擎',
        inst_modelIq4r: 'IQ4R 模型',
        inst_modelIq3r: 'IQ3R 模型',
        inst_winScripts: 'Windows 启停脚本',
        inst_provider: 'DSH 模型接入（provider）',
        inst_ok: '正常',
        inst_missing: '缺失',
      },
      en: {
        panel: 'Qwen4 Console',
        title: 'Qwen4 Console',
        subtitle: 'Radiance backend · two local Qwen4 models',
        service: 'Radiance service',
        online: 'Running',
        offline: 'Stopped',
        version: 'Version',
        uptime: 'Uptime',
        residentTag: 'Resident',
        offlineTag: 'Not resident',
        modelPick: 'Select model',
        modelPickHint: 'One model expanded at a time: pick a model to show its settings and actions',
        unloadModel: 'Unload this model',
        unloaded: 'Model unloaded, engine stopped',
        stopUnloadHint: 'Stopping unloads every loaded model (single instance); reload by starting again',
        kvUsage: 'KV usage',
        prefill: 'Prefill',
        decode: 'Decode',
        device: 'GPU',
        vram: 'VRAM',
        cacheHit: 'Prefix hit',
        mem: 'Memory',
        memWsl: 'Memory (WSL)',
        statsNote: 'Speeds measured from the last completed request; Memory = whole machine (Task-Manager-like), WSL = inside the Linux VM',
        speedPrefill: 'Prefill',
        speedBusy: 'Generating',
        speedLast: 'Last',
        speedLiveHint: 'Radiance live speed (about a 1-second window)',
        speedLastHint: 'Decode speed of the previous request',
        phaseEngine: 'Starting engine',
        phaseModel: 'Loading model (weights + KV)',
        phaseSave: 'Saving cache and exiting',
        phaseFinish: 'Finishing up',
        phaseWsl: 'Booting the WSL VM',
        phaseWslDown: 'Shutting the WSL VM down',
        progElapsed: '{s}s elapsed',
        coldPrefill: 'Cold-start prefill: this turn\'s prefix hit {pct}% — first token takes tens of seconds (prefix cache reset after engine restart)',
        memTitle: 'Weight placement (memory ledger)',
        memVram: 'VRAM',
        memRam: 'RAM',
        memDisk: 'Disk (model file)',
        memDiskTotal: '({n} models total)',
        memHint: 'Empty bar = RAM+VRAM total; blue = VRAM used, green = RAM used (incl. host pool and WSL)',
        apiTitle: 'API endpoints',
        apiBase: 'Base URL',
        apiChat: 'Chat Completions',
        apiModels: 'Models list',
        apiLan: 'LAN (other devices)',
        apiFmtChat: '/v1/chat/completions — OpenAI-compatible Chat Completions: stream:true for SSE streaming; reasoning content in reasoning_content.',
        apiFmtComp: '/v1/completions — OpenAI-compatible legacy Text Completions (prompt-style).',
        apiFmtModels: '/v1/models — OpenAI-compatible model list.',
        copyBtn: 'Copy',
        apiUse: 'Use this',
        apiActive: 'In use',
        apiSet: 'Base URL set to {u} (DSH provider updated)',
        inFlight: 'In flight',
        waiting: 'Queued',
        stopService: 'Stop Radiance',
        startService: 'Start Radiance',
        startServiceHint: 'Brings up the engine (WSL + Radiance) only — no model; load one with its "Load this model" button',
        engineNoModel: 'engine online · no model resident',
        stopping: 'Stopping (waiting for the cache archive, up to 3 min)…',
        wslStart: 'Start WSL',
        wslStartHint: 'boot the WSL VM only — does not start Radiance or load a model (no-op if already up); WSL-level settings like mirrored apply on WSL start',
        wslStartToast: 'booting WSL…',
        wslStarted: 'WSL started',
        wslStopped: 'WSL shut down (Radiance stops with it)',
        wslStop: 'Shut down WSL',
        wslStopHint: 'wsl --shutdown: VM and engine stop together; use 停止服务 for a graceful engine-only stop',
        wslStopToast: 'shutting WSL down (engine goes with it)…',
        starting: 'Starting, waiting for the engine…',
        startElapsed: '{s}s',
        loadModel: 'Load this model',
        switchModel: 'Switch to this model',
        switching: 'Switching…',
        loadAfterUnload: 'Single instance: unload the loaded model first',
        unloadingNow: 'Unloading {name}… (waiting for the cache archive, up to 3 min)',
        loadingNow: 'Loading {name}… (about a minute)',
        loadedNow: '{name} loaded',
        unloading: 'Unloading…',
        loading: 'Loading…',
        loadTimeout: 'Load timed out, press Refresh to check the service',
        context: 'Context length',
        unitTokens: 'tokens',
        contextHint: 'Free input, up to {max} (1M trained context)',
        kvResident: 'KV-resident tokens',
        kvResidentHint: 'KV tokens pinned in VRAM; follows the context length unless edited',
        concurrency: 'Concurrency',
        concurrencyHint: 'max-num-seqs ({min}–{max}); a restart is needed after changes',
        hotConcurrency: 'Apply live',
        hotDone: 'Concurrency set live to {n}',
        draft: 'Draft tokens',
        draftHint: 'num-speculative-tokens · speculative decoding draft length ({min}–{max}); 0 = off, needs restart',
        maxOut: 'Max output',
        maxOutHint: 'Maximum tokens per reply ({min}–{max}); applies to new sessions',
        hostPool: 'Expert host pool',
        hostPoolHint: 'host-pool-mib · pinned RAM for expert weights the GPU reads directly ({min}–{max} MiB); 0 = off, needs restart',
        prefixCache: 'Prefix-cache host tier',
        prefixCacheHint: 'prefix-cache-mib · host-RAM tier pinning finished-conversation KV ({min}–{max} MiB); bigger = more cache hits on the first message after reload, more RAM; needs restart',

        kvEstHint: 'Current KV ≈ {gib} GiB',
        diagTitle: 'Model did not load',
        diagBody: 'The engine has not come up after {s}s — the settings likely exceed what this machine can hold.',
        diagKv: 'Current KV: {res} tokens × {dtype} ≈ {gib} GiB',
        diagMachine: 'Machine: {ram} GB RAM',
        diagMachineGpu: ' · GPU {gpu} ({vram} GB VRAM)',
        diagHints: 'Try in order of payoff (then press "Load this model"):',
        diagH1: '① Lower KV quantization: {from} → {to}, saves ~{save} GiB',
        diagH2: '② Halve KV-resident: {res} → {half}, saves ~{save} GiB',
        diagH3: '③ Raise host pool: {pool} → {pool2} MiB (more experts in RAM)',
        diagH4: '④ Lower context: {ctx} → {half}',
        diagLog: 'Engine log (tail):',
        diagNoLog: '(no log yet)',
        kvDtype: 'KV cache quantization',
        visionTower: 'Vision encoder load location',
        visionTowerHint: 'The vision encoder tower is 36 units, ~0.8 G. ram = that 0.8 G stays in the pinned host pool and the GPU reads them in place (no VRAM cost, default); vram = moved onto the card (costs 0.8 G VRAM, faster reads). The only difference is where that 0.8 G sits',
        visionTowerRam: 'ram (host pool)',
        visionTowerVram: 'vram (card)',
        kvHint: 'Ascending by bits: i4r ≈ Q4, i6r ≈ Q5–Q6',
        kvI4r: 'i4r · rotated 4-bit (cheapest)',
        kvI6r: 'i6r · rotated 6-bit',
        kvFp8: 'fp8 · 8-bit float',
        kvI8: 'i8 · 8-bit integer',
        kvBf16: 'bf16 · 16-bit (best quality)',
        thinking: 'Thinking',
        thinkingOn: 'Thinking on',
        thinkingOff: 'Thinking off',
        effort: 'Thinking effort',
        effortHint: 'Low to high: minimal → low → high → xhigh',
        temperature: 'Temperature',
        temperatureHint: 'temperature · sampling randomness: lower = steadier, higher = more varied/creative (0–2, default 1.0); yaml default, effective after engine restart',
        topP: 'Top-P',
        topPHint: 'top_p · nucleus sampling: keep candidates covering this cumulative probability, cut the tail (0–1, default 0.95); yaml default, effective after engine restart',
        topK: 'Top-K',
        topKHint: 'top_k · keep only the top K candidates (0 = default 1024, default 20); yaml default, effective after engine restart',
        minP: 'Min-P',
        minPHint: 'min_p · drop candidates below top probability × this value (0 = off, default 0); yaml default, effective after engine restart',
        repetitionPenalty: 'Repetition penalty',
        repetitionPenaltyHint: 'repetition_penalty · >1 penalizes recently used words to avoid loops (typical 1.05–1.15, default 1.0 = off; looks back 64 tokens); yaml default, effective after engine restart',
        efMinimal: 'minimal · lowest',
        efLow: 'low · low',
        efHigh: 'high · high',
        efXhigh: 'xhigh · highest',
        test: 'Test request',
        testRunning: 'Requesting…',
        testPrompt: 'Test prompt',
        testResult: 'Thinking {r} chars · answer {c} chars · {tok} tokens · {ms} ms',
        testNoReasoning: 'No reasoning content this time',
        apply: 'Apply',
        applyRestart: 'Apply and restart',
        applying: 'Applying…',
        restore: 'Restore',
        restored: 'Restored to the initial settings (not applied yet)',
        restoreAll: 'Restore all',
        restoredAll: 'Both models restored to the initial settings (not applied yet)',
        copyYaml: 'Copy YAML',
        copied: 'YAML copied',
        exportYaml: 'Export YAML',
        dirty: 'Unapplied changes',
        clean: 'Matches the config',
        configFile: 'Config',
        modelFile: 'Weights',
        refresh: 'Refresh',
        restartNeeded: 'Restart needed',
        offlineNote: 'Radiance is stopped; changes take effect on the next start',
        error: 'Something went wrong',
        savedOk: 'Saved',
        applyOk: 'Config written',
        noYaml: 'Config file not readable',
        thinkingNote: 'The thinking switch and effort drive test requests and are saved as this model\u2019s default thinking settings',
        installTitle: 'One-click install / environment check',
        installDesc: 'Checks that WSL, ROCm, the Radiance source and engine, both models, the Windows start/stop scripts and the DSH model provider are in place; missing parts can be downloaded and installed in one click (network + admin rights; enabling WSL may need a reboot).',
        installDetect: 'Check for missing parts',
        installChecking: 'Checking…',
        installGo: 'Download and install missing parts',
        installConfirm: 'This downloads and installs the missing components (about 80 GB of models, needs network; asks for administrator rights; enabling WSL may need a reboot). Continue?',
        installYes: 'Install',
        installCancel: 'Cancel',
        installStarted: 'Installer started in a separate window; progress appears below',
        installAlready: 'Installer is already running',
        installNoMissing: 'Everything is ready',
        installMissing: '{n} missing',
        installRunning: 'Installing',
        installReboot: 'A reboot is needed; the install resumes automatically after sign-in (or run it again)',
        installLog: 'Install log',
        logSource: 'Log source',
        logServer: 'Server log (Radiance)',
        logInstallEmpty: 'No install log yet',
        logServerEmpty: 'No server log yet (Radiance has not started)',
        logWslOff: 'WSL is not running; server log is unavailable',
        logReadFailed: 'Could not read server log',
        logAutoRefresh: 'Auto-refreshes every 2 s',
        installInstallerMissing: 'The plugin is missing its installer folder; automatic installation is unavailable',
        instNeedWsl: 'WSL is not installed: the other items are treated as a fresh install (detection needs WSL to boot).',
        inst_wsl: 'WSL and Ubuntu-24.04',
        inst_wslFiles: 'WSL-side scripts and config',
        inst_rocm: 'ROCm 7.2.4',
        inst_source: 'Radiance source',
        inst_engine: 'Radiance engine',
        inst_modelIq4r: 'IQ4R model',
        inst_modelIq3r: 'IQ3R model',
        inst_winScripts: 'Windows start/stop scripts',
        inst_provider: 'DSH model provider',
        inst_ok: 'OK',
        inst_missing: 'Missing',
      },
    }

    const STYLE_ID = 'qwen4-console-style'

    function ensureStyles() {
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = `
.q4c-page { box-sizing: border-box; width: 100%; max-width: 1080px; margin: 0 auto; padding: 20px 22px 48px; color: var(--dsw-alias-label-primary, #eee); flex: 1 1 auto; min-height: 0; height: 100%; overflow: hidden auto; scrollbar-width: thin; scrollbar-color: var(--dsw-alias-border-l2, #3a3a3a) transparent; }
.q4c-page::-webkit-scrollbar { width: 10px; }
.q4c-page::-webkit-scrollbar-track { background: transparent; }
.q4c-page::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l2, #3a3a3a); border-radius: 5px; border: 2px solid transparent; background-clip: content-box; }
.q4c-page::-webkit-scrollbar-thumb:hover { background-color: var(--dsw-alias-label-tertiary, #5a5a5a); }
.q4c-h1 { margin: 0; font-size: 20px; font-weight: 650; }
.q4c-sub { margin: 4px 0 18px; font-size: 13px; color: var(--dsw-alias-label-secondary, #999); }
.q4c-card { border: .5px solid var(--dsw-alias-border-l2, #333); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, #1c1c1c); padding: 16px 18px; margin-bottom: 16px; }
.q4c-card-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.q4c-card-title { font-size: 15.5px; font-weight: 600; }
.q4c-badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font-size: 12px; border: .5px solid var(--dsw-alias-border-l2, #3a3a3a); color: var(--dsw-alias-label-secondary, #aaa); }
.q4c-badge[data-on="true"] { color: var(--dsw-alias-state-success-primary, #3fb950); border-color: var(--dsw-alias-state-success-primary, #3fb950); }
.q4c-badge[data-warn="true"] { color: var(--dsw-alias-state-warning-primary, #d29922); border-color: var(--dsw-alias-state-warning-primary, #d29922); }
.q4c-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-border-l2, #444); display: inline-block; }
.q4c-dot[data-on="true"] { background: var(--dsw-alias-state-success-primary, #3fb950); box-shadow: 0 0 6px var(--dsw-alias-state-success-primary, #3fb950); }
.q4c-stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px 18px; margin: 10px 0; }
.q4c-stat { font-size: 12.5px; color: var(--dsw-alias-label-secondary, #999); }
.q4c-stat b { display: block; font-size: 13.5px; font-weight: 550; color: var(--dsw-alias-label-primary, #eee); }
.q4c-bar { height: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, #2a2a2a); overflow: hidden; margin-top: 4px; }
.q4c-bar > div { height: 100%; border-radius: 3px; background: var(--dsw-alias-accent-primary, #4a8fe2); transition: width .4s; }
.q4c-btnrow { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
.q4c-btn { appearance: none; padding: 6px 14px; border-radius: 8px; border: .5px solid var(--dsw-alias-border-l2, #444); background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
.q4c-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.06)); }
.q4c-btn:disabled { opacity: .45; cursor: default; }
.q4c-btn[data-primary="true"] { border-color: transparent; background: var(--dsw-alias-accent-primary, #2f6feb); color: #fff; }
.q4c-btn[data-danger="true"] { color: var(--dsw-alias-state-error-primary, #f85149); }
.q4c-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(430px, 1fr)); gap: 16px; }
.q4c-field { margin-bottom: 12px; }
.q4c-label { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 550; margin-bottom: 4px; }
.q4c-input, .q4c-select { box-sizing: border-box; width: 100%; max-width: 320px; padding: 6px 10px; border-radius: 8px; border: .5px solid var(--dsw-alias-border-l2, #444); background: var(--dsw-alias-bg-layer-2, #232323); color: inherit; font: inherit; font-size: 13px; }
.q4c-input:focus, .q4c-select:focus { outline: 1px solid var(--dsw-alias-accent-primary, #4a8fe2); }
.q4c-hint { font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); margin-top: 3px; }
.q4c-switch { appearance: none; width: 38px; height: 21px; border-radius: 999px; border: .5px solid var(--dsw-alias-border-l2, #444); background: var(--dsw-alias-bg-layer-2, #2a2a2a); position: relative; cursor: pointer; flex: none; }
.q4c-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 15px; height: 15px; border-radius: 50%; background: var(--dsw-alias-label-secondary, #999); transition: left .15s, background .15s; }
.q4c-switch[aria-checked="true"] { background: var(--dsw-alias-accent-primary, #2f6feb); border-color: transparent; }
.q4c-switch[aria-checked="true"]::after { left: 19px; background: #fff; }
.q4c-inline { display: flex; align-items: center; gap: 10px; }
.q4c-meta { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #777); word-break: break-all; margin-top: 6px; }
.q4c-test-out { margin-top: 8px; padding: 10px 12px; border-radius: 8px; border: .5px solid var(--dsw-alias-border-l2, #333); background: var(--dsw-alias-bg-layer-2, #202020); font-size: 12.5px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; }
.q4c-log-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 10px 0 4px; }
.q4c-log-head .q4c-label { margin: 0; font-weight: 500; }
.q4c-log-head .q4c-select { width: auto; min-width: 150px; max-width: none; padding: 4px 8px; font-size: 12.5px; }
.q4c-logbox { margin-top: 0; max-height: 230px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.55; }
.q4c-logbox[data-empty="true"] { color: var(--dsw-alias-label-tertiary, #888); }
.q4c-toast { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); z-index: 10000; padding: 9px 18px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, #1f1f1f); border: .5px solid var(--dsw-alias-border-l2, #333); color: var(--dsw-alias-label-primary, #eee); font-size: 13.5px; box-shadow: 0 6px 24px rgba(0,0,0,.35); max-width: 80vw; }
.q4c-toast[data-ok="false"] { color: var(--dsw-alias-state-error-primary, #f85149); }
.q4c-spinner { display: inline-block; width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--dsw-alias-border-l2, #555); border-top-color: var(--dsw-alias-accent-primary, #4a8fe2); animation: q4c-spin .9s linear infinite; vertical-align: -2px; margin-right: 6px; }
@keyframes q4c-spin { to { transform: rotate(360deg); } }
.q4c-progress { font-size: 12.5px; color: var(--dsw-alias-label-secondary, #999); display: inline-flex; align-items: center; }
      `
      document.head.appendChild(style)
    }

    function bindLocale(ctx) {
      ctx.effect(() => {
        try {
          return ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en })
        } catch (error) {
          if (!String(error?.message).includes('already has locale')) throw error
        }
      }, 'qwen4-console: locale')
      return ctx.locale.bind(NS)
    }

    /* ---- 宿主接口 ---- */

    async function getJson(path) {
      const response = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store' })
      const payload = await response.json().catch(() => ({}))
      // /status 在引擎没开时会带一个说明性的 error 字段（如 "fetch failed"），那不是请求失败：
      // 这里若把它当错误抛掉，WSL 小灯就永远更新不了（Radiance 没开时）。只有 HTTP 非 2xx 才算失败。
      if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`)
      if (payload.error && path !== '/status') throw new Error(payload.error)
      return payload
    }

    async function postJson(path, body) {
      const response = await fetch(API + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(300000),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload.error) throw new Error(payload.error || `HTTP ${response.status}`)
      return payload
    }

    /* ---- 小组件 ---- */

    function PanelIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.2, 'aria-hidden': true,
        style: { flex: 'none' },
      },
        h('circle', { cx: 8, cy: 8, r: 6.4 }),
        h('circle', { cx: 8, cy: 8, r: 3.1, opacity: 0.75 }),
        h('path', { d: 'M8 8 L12.4 4.1' }),
        h('circle', { cx: 8, cy: 8, r: 1.15, fill: 'currentColor', stroke: 'none' }),
      )
    }

    /* 侧边栏「Qwen4 调试台」右侧的实时速度徽标。
     * 数据来自宿主 /live（引擎 /stats 的 decode_tps ≈ 1 秒衰减窗口），不碰 WSL/UNC。
     * wide=false（侧边栏收成图标）时不占位也不轮询，避免盖住图标。 */
    function SidebarTrailing({ wide, t }) {
      const [live, setLive] = React.useState(null)
      const [lastTps, setLastTps] = React.useState(null)

      React.useEffect(() => {
        if (wide !== true) return undefined
        let cancelled = false
        let timer = null
        const poll = async () => {
          if (document.hidden) return
          try {
            const data = await getJson('/live')
            if (!cancelled) setLive(data)
          } catch { /* 引擎没开时保留上一次值，下一轮再试 */ }
        }
        void poll()
        timer = setInterval(poll, POLL_MS_ACTIVE)
        return () => { cancelled = true; if (timer) clearInterval(timer) }
      }, [wide])

      React.useEffect(() => {
        if (live?.online === true && (live.inFlight ?? 0) > 0 && typeof live.decodeTps === 'number' && live.decodeTps > 0) {
          setLastTps(live.decodeTps)
        }
      }, [live])

      if (wide !== true || !live || live.online !== true) return null
      const inFlight = (live.inFlight ?? 0) > 0
      if (inFlight) {
        if (typeof live.decodeTps === 'number' && live.decodeTps > 0) {
          return h('span', {
            title: t('speedLiveHint'),
            style: { whiteSpace: 'nowrap', color: 'var(--dsw-alias-state-success-primary, #3fb950)' },
          }, `${Math.round(live.decodeTps)} tok/s`)
        }
        if (typeof live.prefillTps === 'number' && live.prefillTps > 0) {
          return h('span', { title: t('speedLiveHint'), style: { whiteSpace: 'nowrap' } },
            `${t('speedPrefill')} ${Math.round(live.prefillTps)} tok/s`)
        }
        return h('span', { title: t('speedLiveHint'), style: { whiteSpace: 'nowrap' } }, t('speedBusy'))
      }
      if (typeof lastTps === 'number' && lastTps > 0) {
        return h('span', { title: t('speedLastHint'), style: { whiteSpace: 'nowrap', opacity: 0.72 } },
          `${t('speedLast')} ${Math.round(lastTps)} tok/s`)
      }
      return null
    }

    function Switch({ checked, onChange, label }) {
      return h('button', {
        type: 'button',
        className: 'q4c-switch',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        onClick: () => onChange(!checked),
      })
    }

    function formatNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN') : '–'
    }

    function formatUptime(seconds) {
      if (!Number.isFinite(seconds)) return '–'
      const s = Math.floor(seconds)
      if (s < 60) return `${s}s`
      if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
      return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes)) return '–'
      const gb = bytes / (1024 ** 3)
      return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / (1024 ** 2)).toFixed(0)} MB`
    }

    function parseForm(form) {
      const int = (value) => {
        const parsed = Number.parseInt(String(value ?? '').trim(), 10)
        return Number.isFinite(parsed) ? parsed : null
      }
      const flt = (value) => {
        const parsed = Number.parseFloat(String(value ?? '').trim())
        return Number.isFinite(parsed) ? parsed : null
      }

      return {
        context: int(form.context),
        kvResident: int(form.kvResident),
        concurrency: int(form.concurrency),
        speculative: int(form.speculative),
        maxTokens: int(form.maxTokens),
        hostPoolMib: int(form.hostPoolMib),
        prefixCacheMib: int(form.prefixCacheMib),
        temperature: flt(form.temperature),
        topP: flt(form.topP),
        topK: int(form.topK),
        minP: flt(form.minP),
        repetitionPenalty: flt(form.repetitionPenalty),

        kvDtype: form.kvDtype || null,
        visionTower: form.visionTower || null,
        thinking: form.thinking !== false,
        effort: form.effort || null,
      }
    }

    function sameSettings(a, b) {
      if (!a || !b) return false
      return a.context === b.context && a.kvResident === b.kvResident &&
        a.concurrency === b.concurrency && a.speculative === b.speculative &&
        a.maxTokens === b.maxTokens && a.hostPoolMib === b.hostPoolMib &&
        a.prefixCacheMib === b.prefixCacheMib &&
        a.temperature === b.temperature && a.topP === b.topP &&
        a.topK === b.topK && a.minP === b.minP &&
        a.repetitionPenalty === b.repetitionPenalty &&

        a.kvDtype === b.kvDtype &&
        a.visionTower === b.visionTower
    }

    // KV 显存估算（KiB/token，按实测校准：512K × i6r = 4.53 GiB）
    const KV_KIB_PER_TOKEN = { i4r: 6.2, i6r: 9.3, fp8: 12.4, i8: 12.4, bf16: 24.8 }
    function kvGiB(resident, dtype) {
      const r = Number(resident)
      if (!Number.isFinite(r) || r <= 0) return 0
      return r * (KV_KIB_PER_TOKEN[dtype] ?? 9.3) / 1048576
    }

    /* ---- 模型卡片 ---- */

    function ModelCard({ t, entry, status, form, onFormChange, onAction, busy, testResult, pendingPhase, loadProgress }) {
      const resident = status?.online === true && status?.model === entry.name
      const otherResident = status?.online === true && status?.model != null && status?.model !== entry.name
      const parsed = parseForm(form)
      // maxTokens 只存在于 provider 配置（不在 yaml 里），用它的生效值参与脏检查。
      const effective = entry.current
        ? { ...entry.current, maxTokens: entry.provider?.maxTokens ?? entry.baseline?.maxTokens ?? null }
        : null
      const dirty = !sameSettings(parsed, effective)
      const kvKey = { i4r: 'kvI4r', i6r: 'kvI6r', fp8: 'kvFp8', i8: 'kvI8', bf16: 'kvBf16' }
      // KV 实时估算（跟着表单变，调之前就有数）
      const kvResForEst = Number(form.kvResident || form.context)
      const kvGibEst = kvGiB(kvResForEst, form.kvDtype)
      const kvHintText = t('kvHint') + (kvGibEst > 0 ? ' · ' + t('kvEstHint', { gib: kvGibEst.toFixed(1) }) : '')
      const efKey = { minimal: 'efMinimal', low: 'efLow', high: 'efHigh', xhigh: 'efXhigh' }

      const numberField = (field, label, hint, extra) => h('div', { className: 'q4c-field' },
        h('div', { className: 'q4c-label' }, label),
        h('div', { className: 'q4c-inline' },
          h('input', {
            className: 'q4c-input',
            type: 'number',
            value: form[field],
            onChange: (event) => onFormChange(field, event.target.value, extra),
          }),
          extra?.after,
        ),
        hint ? h('div', { className: 'q4c-hint' }, hint) : null,
      )

      return h('div', { className: 'q4c-card' },
        h('div', { className: 'q4c-card-head' },
          h('span', { className: 'q4c-card-title' }, entry.label),
          h('span', { className: 'q4c-badge', 'data-on': resident ? 'true' : 'false' },
            h('span', { className: 'q4c-dot', 'data-on': resident ? 'true' : 'false' }),
            resident ? t('residentTag') : t('offlineTag'),
          ),
          dirty ? h('span', { className: 'q4c-badge', 'data-warn': 'true' }, t('dirty')) : h('span', { className: 'q4c-badge' }, t('clean')),
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            disabled: busy.load === true || (otherResident && !resident),
            onClick: () => onAction('load'),
          }, busy.load === true ? h('span', { className: 'q4c-spinner' }) : null,
            busy.load === true
              ? pendingPhase === 'unload' ? t('unloading') : t('loading')
              : resident ? t('unloadModel') : t('loadModel')),
          otherResident && !resident
            ? h('span', { className: 'q4c-hint', style: { margin: 0 } }, t('loadAfterUnload'))
            : null,
        ),
        // 加载/卸载进度条：紧跟卡头的「加载/卸载此模型」按钮下方。
        loadProgress
          ? h('div', { style: { marginTop: 10 } },
            h('div', { style: { fontSize: 12.5, marginBottom: 4, display: 'flex', justifyContent: 'space-between' } },
              h('span', null, t(`phase${loadProgress.phase}`)),
              h('b', null, `${loadProgress.pct}% · ${t('progElapsed', { s: loadProgress.elapsedS ?? 0 })}`),
            ),
            h('div', { className: 'q4c-bar' }, h('div', { style: { width: `${loadProgress.pct}%` } })),
          )
          : null,
        h('div', { className: 'q4c-meta' },
          `${t('configFile')}: ${entry.configFile}\n${t('modelFile')}: ${entry.modelFile}`,
        ),
        entry.current === null
          ? h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('noYaml'))
          : null,

        numberField('context', t('context'), t('contextHint', { max: formatNumber(1048576) }), {
          after: h('span', { className: 'q4c-hint', style: { margin: 0 } }, t('unitTokens')),
        }),
        numberField('kvResident', t('kvResident'), t('kvResidentHint')),
        numberField('speculative', t('draft'), t('draftHint', { min: 0, max: 16 })),
        numberField('maxTokens', t('maxOut'), t('maxOutHint', { min: formatNumber(512), max: formatNumber(131072) })),
        numberField('hostPoolMib', t('hostPool'), t('hostPoolHint', { min: 0, max: formatNumber(32768) })),
        numberField('prefixCacheMib', t('prefixCache'), t('prefixCacheHint', { min: formatNumber(256), max: formatNumber(8192) })),
        numberField('temperature', t('temperature'), t('temperatureHint')),
        numberField('topP', t('topP'), t('topPHint')),
        numberField('topK', t('topK'), t('topKHint')),
        numberField('minP', t('minP'), t('minPHint')),
        numberField('repetitionPenalty', t('repetitionPenalty'), t('repetitionPenaltyHint')),

        numberField('concurrency', t('concurrency'), t('concurrencyHint', { min: 1, max: 32 }), {
          after: resident
            ? h('button', {
              type: 'button',
              className: 'q4c-btn',
              disabled: busy.hot === true || parsed.concurrency === entry.current?.concurrency,
              onClick: () => onAction('hot', parsed.concurrency),
            }, busy.hot ? h('span', { className: 'q4c-spinner' }) : null, t('hotConcurrency'))
            : null,
        }),

        h('div', { className: 'q4c-field' },
          h('div', { className: 'q4c-label' }, t('kvDtype')),
          h('select', {
            className: 'q4c-select',
            value: form.kvDtype,
            onChange: (event) => onFormChange('kvDtype', event.target.value),
          }, (entry.kvDtypes ?? ['i4r', 'i6r', 'fp8', 'i8', 'bf16']).map((dtype) =>
            h('option', { key: dtype, value: dtype }, t(kvKey[dtype] ?? dtype)))),
          h('div', { className: 'q4c-hint' }, kvHintText),
        ),

        h('div', { className: 'q4c-field' },
          h('div', { className: 'q4c-label' }, t('visionTower')),
          h('select', {
            className: 'q4c-select',
            value: form.visionTower ?? 'ram',
            onChange: (event) => onFormChange('visionTower', event.target.value),
          },
            h('option', { value: 'ram' }, t('visionTowerRam')),
            h('option', { value: 'vram' }, t('visionTowerVram'))),
          h('div', { className: 'q4c-hint' }, t('visionTowerHint')),
        ),

        h('div', { className: 'q4c-field' },
          h('div', { className: 'q4c-label' }, t('thinking')),
          h('div', { className: 'q4c-inline' },
            h(Switch, {
              checked: form.thinking !== false,
              label: t('thinking'),
              onChange: (value) => onFormChange('thinking', value),
            }),
            h('span', { style: { fontSize: 13 } }, form.thinking !== false ? t('thinkingOn') : t('thinkingOff')),
          ),
          form.thinking !== false
            ? h('div', { style: { marginTop: 8 } },
              h('div', { className: 'q4c-label' }, t('effort')),
              h('select', {
                className: 'q4c-select',
                value: form.effort ?? '',
                onChange: (event) => onFormChange('effort', event.target.value),
              },
                h('option', { value: '' }, '–'),
                (entry.efforts ?? ['minimal', 'low', 'high', 'xhigh']).map((effort) =>
                  h('option', { key: effort, value: effort }, t(efKey[effort] ?? effort))),
              ),
              h('div', { className: 'q4c-hint' }, t('effortHint')))
            : null,
          h('div', { className: 'q4c-hint' }, t('thinkingNote')),
          h('div', { className: 'q4c-btnrow' },
            h('button', {
              type: 'button',
              className: 'q4c-btn',
              disabled: busy.test === true,
              onClick: () => onAction('test'),
            }, busy.test === true ? h('span', { className: 'q4c-spinner' }) : null, busy.test === true ? t('testRunning') : t('test')),
          ),
          testResult
            ? h('div', { className: 'q4c-test-out' },
              testResult.error
                ? `${t('error')}: ${testResult.error}`
                : [
                  testResult.reasoning
                    ? `【思考】\n${testResult.reasoning}`
                    : t('testNoReasoning'),
                  `\n\n【回答】\n${testResult.content}`,
                  `\n\n${t('testResult', {
                    r: formatNumber((testResult.reasoning ?? '').length),
                    c: formatNumber((testResult.content ?? '').length),
                    tok: formatNumber(testResult.usage?.completion_tokens ?? testResult.usage?.completionTokens ?? null),
                    ms: formatNumber(testResult.ms),
                  })}`,
                ].join(''))
            : null,
        ),

        h('div', { className: 'q4c-btnrow' },
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            'data-primary': 'true',
            disabled: busy.apply === true || !dirty,
            onClick: () => onAction('apply', false),
          }, busy.apply === true ? h('span', { className: 'q4c-spinner' }) : null, t('apply')),
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            disabled: busy.apply === true || !dirty,
            onClick: () => onAction('apply', true),
          }, t('applyRestart')),
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            disabled: busy.restore === true,
            onClick: () => onAction('restore'),
          }, t('restore')),
        ),
        h('div', { className: 'q4c-btnrow' },
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            onClick: () => onAction('copy'),
          }, t('copyYaml')),
          h('button', {
            type: 'button',
            className: 'q4c-btn',
            onClick: () => onAction('export'),
          }, t('exportYaml')),
        ),
        status?.online !== true ? h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('offlineNote')) : null,
      )
    }

    /* ---- 加载失败诊断卡 ---- */

    function DiagCard({ t, status, diag, entry }) {
      const [log, setLog] = React.useState(null)
      React.useEffect(() => {
        let cancelled = false
        getJson('/logtail')
          .then((d) => { if (!cancelled) setLog(d) })
          .catch(() => { if (!cancelled) setLog({ exists: false, lines: [] }) })
        return () => { cancelled = true }
      }, [diag?.key])

      if (!entry) return null
      const cur = entry.current ?? {}
      const res = cur.kvResident ?? cur.context ?? 0
      const dtype = cur.kvDtype ?? '?'
      const gib = kvGiB(res, dtype)
      const order = ['i4r', 'i6r', 'fp8', 'i8', 'bf16']
      const idx = order.indexOf(dtype)
      const hints = []
      if (idx > 0) {
        const to = order[idx - 1]
        hints.push(t('diagH1', { from: dtype, to, save: (kvGiB(res, dtype) - kvGiB(res, to)).toFixed(1) }))
      }
      const half = Math.floor(res / 2)
      hints.push(t('diagH2', { res: formatNumber(res), half: formatNumber(half), save: (gib - kvGiB(half, dtype)).toFixed(1) }))
      if (cur.hostPoolMib) {
        hints.push(t('diagH3', { pool: formatNumber(cur.hostPoolMib), pool2: formatNumber(cur.hostPoolMib + 4096) }))
      }
      const ctx = cur.context ?? res
      if (ctx > 0) {
        hints.push(t('diagH4', { ctx: formatNumber(ctx), half: formatNumber(Math.floor(ctx / 2)) }))
      }
      const ram = status?.hostRamBytes ? Math.round(status.hostRamBytes / 1073741824) : null
      const dev = status?.deviceInfo
      const machine = (ram ? t('diagMachine', { ram }) : '') +
        (dev ? t('diagMachineGpu', { gpu: dev.name, vram: (dev.vramBytes / 1073741824).toFixed(0) }) : '')

      return h('div', { className: 'q4c-card', style: { borderColor: 'var(--dsw-alias-state-warning-primary, #d29922)' } },
        h('div', { className: 'q4c-card-head' },
          h('span', { className: 'q4c-card-title' }, `${t('diagTitle')} —— ${entry.label}`),
        ),
        h('div', { style: { fontSize: 13, marginBottom: 8 } }, t('diagBody', { s: diag.seconds })),
        h('div', { style: { fontSize: 12.5, marginBottom: 4 } },
          t('diagKv', { res: formatNumber(res), dtype, gib: gib.toFixed(1) })),
        machine ? h('div', { style: { fontSize: 12.5, marginBottom: 8 } }, machine) : null,
        h('div', { style: { fontSize: 13, fontWeight: 600, margin: '8px 0 4px' } }, t('diagHints')),
        h('ul', { style: { margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.9 } },
          hints.map((x, i) => h('li', { key: i }, x))),
        h('div', { style: { fontSize: 12.5, fontWeight: 600, margin: '10px 0 4px' } }, t('diagLog')),
        log && log.exists && log.lines.length
          ? h('div', { className: 'q4c-test-out', style: { maxHeight: 180 } }, log.lines.join('\n'))
          : h('div', { className: 'q4c-hint' }, t('diagNoLog')),
      )
    }

    /* ---- 日志来源选择：安装日志 / Radiance 服务日志（尾部，自动刷新） ---- */

    const LOG_SOURCE_KEY = 'qwen4-console.logSource'

    function LogViewer({ t, installLog, wslRunning }) {
      const [source, setSource] = React.useState(() => {
        try {
          return window.localStorage.getItem(LOG_SOURCE_KEY) === 'server' ? 'server' : 'install'
        } catch {
          return 'install'
        }
      })
      const [serverLog, setServerLog] = React.useState({ exists: false, lines: [], error: null })
      const [loading, setLoading] = React.useState(false)
      const boxRef = React.useRef(null)
      const stickRef = React.useRef(true)

      React.useEffect(() => {
        try { window.localStorage.setItem(LOG_SOURCE_KEY, source) } catch { /* 留不住选择也无妨 */ }
      }, [source])

      React.useEffect(() => {
        if (source !== 'server') return undefined
        let cancelled = false
        const tick = async () => {
          if (document.hidden) return
          try {
            const data = await getJson('/logtail?lines=200')
            if (!cancelled) {
              setServerLog({ exists: data?.exists === true, lines: Array.isArray(data?.lines) ? data.lines : [], error: null })
            }
          } catch (error) {
            if (!cancelled) {
              setServerLog((prev) => ({ ...prev, exists: false, lines: [], error: error?.message ?? String(error) }))
            }
          }
        }
        void tick()
        const timer = setInterval(tick, 2000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [source])

      const lines = source === 'server' ? serverLog.lines : installLog
      React.useEffect(() => {
        const el = boxRef.current
        if (el && stickRef.current) el.scrollTop = el.scrollHeight
      }, [source, lines])

      const manualRefresh = async () => {
        setLoading(true)
        stickRef.current = true
        try {
          const data = await getJson('/logtail?lines=200')
          setServerLog({ exists: data?.exists === true, lines: Array.isArray(data?.lines) ? data.lines : [], error: null })
        } catch (error) {
          setServerLog((prev) => ({ ...prev, exists: false, lines: [], error: error?.message ?? String(error) }))
        } finally {
          setLoading(false)
        }
      }

      const onScroll = () => {
        const el = boxRef.current
        if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }

      let text
      let empty = false
      if (lines.length > 0) {
        text = lines.join('\n')
      } else {
        empty = true
        if (source === 'install') text = t('logInstallEmpty')
        else if (serverLog.error) text = `${t('logReadFailed')}: ${serverLog.error}`
        else if (wslRunning === false) text = t('logWslOff')
        else text = t('logServerEmpty')
      }

      return h('div', null,
        h('div', { className: 'q4c-log-head' },
          h('label', { className: 'q4c-label', htmlFor: 'q4c-log-source' }, t('logSource')),
          h('select', {
            id: 'q4c-log-source',
            className: 'q4c-select',
            value: source,
            'aria-label': t('logSource'),
            onChange: (event) => {
              stickRef.current = true
              setSource(event.target.value === 'server' ? 'server' : 'install')
            },
          },
            h('option', { value: 'install' }, t('installLog')),
            h('option', { value: 'server' }, t('logServer')),
          ),
          source === 'server'
            ? h('button', { type: 'button', className: 'q4c-btn', disabled: loading, onClick: () => { void manualRefresh() } },
              loading ? h('span', { className: 'q4c-spinner' }) : null, t('refresh'))
            : null,
          source === 'server' ? h('span', { className: 'q4c-hint', style: { margin: 0 } }, t('logAutoRefresh')) : null,
        ),
        h('div', {
          ref: boxRef,
          className: 'q4c-test-out q4c-logbox',
          'data-empty': empty ? 'true' : 'false',
          style: { marginTop: 0, maxHeight: 230 },
          onScroll,
        }, text),
      )
    }

    /* ---- 主面板 ---- */

    function ConsolePage({ t }) {
      const [settings, setSettings] = React.useState(null)
      const [status, setStatus] = React.useState(null)
      const [forms, setForms] = React.useState({})
      const [selKey, setSelKey] = React.useState(null)
      const [busy, setBusy] = React.useState({})
      const [tests, setTests] = React.useState({})
      const [toast, setToast] = React.useState(null)
      // 切换模型的两阶段进度：{ key, phase: 'unload' | 'load' }
      const [pending, setPending] = React.useState(null)
      // 加载失败诊断卡：{ key, seconds }
      const [diag, setDiag] = React.useState(null)
      // 生成阶段：'prefill' | 'decode' | null（steps 计数器差值判定，给小圆圈用）
      const [genPhase, setGenPhase] = React.useState(null)
      // 插件内置安装器：检测结果 / 安装状态 / 确认弹窗
      const [installInfo, setInstallInfo] = React.useState(null)
      const [installStatus, setInstallStatus] = React.useState(null)
      const [installChecking, setInstallChecking] = React.useState(false)
      const [installConfirm, setInstallConfirm] = React.useState(false)
      const stepsRef = React.useRef(null)
      React.useEffect(() => {
        const sp = status?.stepsPrefill
        const sd = status?.stepsDecode
        if (sp == null || sd == null) { stepsRef.current = null; return }
        const prev = stepsRef.current
        stepsRef.current = { sp, sd }
        if ((status?.inFlight ?? 0) > 0 && prev) {
          const dDec = sd - prev.sd
          const dPre = sp - prev.sp
          setGenPhase(dDec > 0 ? 'decode' : dPre > 0 ? 'prefill' : null)
        } else if ((status?.inFlight ?? 0) === 0) {
          setGenPhase(null)
        }
      }, [status])
      const toastTimer = React.useRef(null)
      const saveTimers = React.useRef({})
      const startAt = React.useRef(null)
      const [, setTick] = React.useState(0)

      const showToast = React.useCallback((text, ok = true) => {
        setToast({ text, ok })
        clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 3600)
      }, [])

      const loadSettings = React.useCallback(async () => {
        try {
          const data = await getJson('/settings')
          setSettings(data)
          setForms((prev) => {
            const next = { ...prev }
            for (const entry of data.models) {
              if (next[entry.key]) continue
              const source = { ...(entry.baseline ?? {}), ...(entry.current ?? {}), ...(entry.saved ?? {}) }
              next[entry.key] = {
                context: String(source.context ?? ''),
                kvResident: String(source.kvResident ?? ''),
                concurrency: String(source.concurrency ?? ''),
                speculative: String(source.speculative ?? ''),
                maxTokens: String(source.maxTokens ?? ''),
                hostPoolMib: String(source.hostPoolMib ?? ''),
                prefixCacheMib: String(source.prefixCacheMib ?? ''),
                temperature: String(source.temperature ?? ''),
                topP: String(source.topP ?? ''),
                topK: String(source.topK ?? ''),
                minP: String(source.minP ?? ''),
                repetitionPenalty: String(source.repetitionPenalty ?? ''),
                visionTower: String(source.visionTower ?? 'ram'),

                kvDtype: source.kvDtype ?? 'i8',
                thinking: source.thinking !== false,
                effort: source.effort ?? '',
                kvTouched: source.kvResident !== undefined && entry.current !== null &&
                  source.kvResident !== entry.current.kvResident,
              }
            }
            return next
          })
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        }
      }, [showToast, t])

      React.useEffect(() => {
        void loadSettings()
      }, [loadSettings])

      // 插件内置安装器：检测 / 启动 / 状态轮询（状态轮询只读状态和日志文件，不触碰 WSL）
      const checkInstall = async () => {
        setInstallChecking(true)
        try {
          setInstallInfo(await getJson('/install/check'))
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        } finally {
          setInstallChecking(false)
        }
      }

      const runInstall = async () => {
        setInstallConfirm(false)
        try {
          const result = await postJson('/install/start', {})
          showToast(result?.alreadyRunning ? t('installAlready') : t('installStarted'))
          try { setInstallStatus(await getJson('/install/status')) } catch { /* 忽略 */ }
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        }
      }

      React.useEffect(() => {
        let cancelled = false
        const tick = async () => {
          if (document.hidden) return
          try {
            const data = await getJson('/install/status')
            if (!cancelled) setInstallStatus(data)
          } catch { /* 忽略 */ }
        }
        void tick()
        const timer = setInterval(tick, 4000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [])

      // 「加载此模型」/ 有任务在跑（progress 非空）/ 有请求在飞（in_flight > 0）期间 1 秒轮询，
      // 进度条与诊断卡靠它；结束后再读一次捕获终值（宿主端残留缓存兜底）；
      // 空闲时 3 秒一次，保证 WSL / Radiance 小灯不滞后。
      const statusActive = pending !== null || (status?.inFlight ?? 0) > 0
        || busy.wslStart === true || busy.wslStop === true
        || busy.start === true || busy.stop === true
        || status?.progress != null
      const pollMs = statusActive ? POLL_MS_ACTIVE : 3000
      React.useEffect(() => {
        let cancelled = false
        const poll = async () => {
          if (document.hidden) return
          try {
            const data = await getJson('/status')
            if (!cancelled) setStatus(data)
          } catch {
            if (!cancelled) setStatus((prev) => (prev ? { ...prev, online: false } : { online: false }))
          }
        }
        void poll()
        let timer = null
        if (pollMs > 0) timer = setInterval(poll, pollMs)
        return () => { cancelled = true; if (timer) clearInterval(timer) }
      }, [pollMs])

      // 切换第二阶段：状态轮询确认新模型驻留后，才结束按钮的忙碌态。
      React.useEffect(() => {
        if (!pending || pending.phase !== 'load') return
        const entry = settings?.models.find((model) => model.key === pending.key)
        if (!entry) return
        if (status?.online === true && status?.model === entry.name) {
          setPending(null)
          setDiag(null)
          setBusy((prev) => ({ ...prev, load: { ...(prev.load ?? {}), [pending.key]: false } }))
          showToast(t('loadedNow', { name: entry.label }))
          return
        }
        // 150 秒预警：引擎迟迟不起 → 诊断卡（多半是参数超了机器上限）
        if (startAt.current && status?.online !== true && Date.now() - startAt.current > 150000) {
          setDiag((d) => (d && d.key === pending.key ? d : { key: pending.key, seconds: Math.floor((Date.now() - startAt.current) / 1000) }))
        }
      }, [pending, status, settings, showToast, t])

      // 兜底：切换/加载超过 5 分钟仍未就绪，报错并解除忙碌。
      React.useEffect(() => {
        if (!pending) return undefined
        const timer = setTimeout(() => {
          setPending(null)
          setBusy((prev) => ({ ...prev, load: { ...(prev.load ?? {}), [pending.key]: false } }))
          showToast(`${t('error')}: ${t('loadTimeout')}`, false)
        }, 300000)
        return () => clearTimeout(timer)
      }, [pending])

      // 启动/停止期间每秒刷新计时显示。
      React.useEffect(() => {
        const starting = busy.start === true || busy.stop === true ||
          Object.values(busy.load ?? {}).some(Boolean) || Object.values(busy.switch ?? {}).some(Boolean)
        if (!starting) return undefined
        const timer = setInterval(() => setTick((value) => value + 1), 1000)
        return () => clearInterval(timer)
      }, [busy.start, busy.load, busy.stop, busy.switch])

      const setBusyKey = (scope, key, value) => {
        setBusy((prev) => ({ ...prev, [scope]: { ...(prev[scope] ?? {}), [key]: value } }))
      }

      const scheduleSave = React.useCallback((key, form) => {
        clearTimeout(saveTimers.current[key])
        saveTimers.current[key] = setTimeout(() => {
          postJson('/save', { key, settings: parseForm(form) }).catch(() => {})
        }, SAVE_DEBOUNCE_MS)
      }, [])

      const onFormChange = (key, field, value) => {
        setForms((prev) => {
          const form = { ...(prev[key] ?? {}), [field]: value }
          // kv-resident 未手动改过时自动跟随上下文。
          if (field === 'context' && form.kvTouched !== true) {
            form.kvResident = value
          }
          if (field === 'kvResident') {
            form.kvTouched = true
          }
          scheduleSave(key, form)
          return { ...prev, [key]: form }
        })
      }

      const refreshAfter = async () => {
        await loadSettings()
        try { setStatus(await getJson('/status')) } catch { /* 轮询兜底 */ }
      }

      const onAction = async (key, action, payload) => {
        const entry = settings?.models.find((model) => model.key === key)
        const form = forms[key]
        if (!entry || !form) return
        let keepBusy = false
        try {
          if (action === 'apply') {
            setBusyKey('apply', key, true)
            const result = await postJson('/apply', { key, settings: parseForm(form), restart: payload === true })
            showToast(result.note || t('applyOk'))
            await refreshAfter()
          } else if (action === 'restore') {
            setBusyKey('restore', key, true)
            await postJson('/restore', { key })
            setForms((prev) => ({
              ...prev,
              [key]: {
                context: String(entry.baseline.context),
                kvResident: String(entry.baseline.kvResident),
                concurrency: String(entry.baseline.concurrency),
                speculative: String(entry.baseline.speculative ?? ''),
                maxTokens: String(entry.baseline.maxTokens ?? ''),
                hostPoolMib: String(entry.baseline.hostPoolMib ?? ''),
                prefixCacheMib: String(entry.baseline.prefixCacheMib ?? ''),
                temperature: String(entry.baseline.temperature ?? ''),
                topP: String(entry.baseline.topP ?? ''),
                topK: String(entry.baseline.topK ?? ''),
                minP: String(entry.baseline.minP ?? ''),
                repetitionPenalty: String(entry.baseline.repetitionPenalty ?? ''),
                visionTower: String(entry.baseline.visionTower ?? 'ram'),

                kvDtype: entry.baseline.kvDtype,
                thinking: entry.baseline.thinking !== false,
                effort: entry.baseline.effort ?? '',
                kvTouched: true,
              },
            }))
            showToast(t('restored'))
            await refreshAfter()
          } else if (action === 'load') {
            const resident = status?.online === true ? status.model : null
            setDiag(null)
            if (resident === entry.name) {
              // 手动卸载：停止引擎即卸载驻留中的模型。
              setBusyKey('load', key, true)
              startAt.current = Date.now()
              setPending({ key, phase: 'unload' })
              showToast(t('stopping'))
              await postJson('/stop', { key })
              setPending(null)
              // 乐观置离线：堵 refreshAfter 落地前 ~1s 的旧状态窗口，
              // 否则此时点加载会被误判成「已驻留」又走一遍卸载
              setStatus((prev) => (prev ? { ...prev, online: false, model: null, modelState: null } : prev))
              showToast(t('unloaded'))
              await refreshAfter()
            } else {
              // 手动加载：引擎空闲时直接拉起选中的模型；
              // busy 保持到状态轮询确认该模型驻留为止。
              setBusyKey('load', key, true)
              startAt.current = Date.now()
              setPending({ key, phase: 'load' })
              showToast(t('starting'))
              await postJson('/start', { key })
              keepBusy = true
              return
            }
          } else if (action === 'hot') {
            setBusyKey('hot', key, true)
            await postJson('/hot-concurrency', { key, value: payload })
            showToast(t('hotDone', { n: formatNumber(payload) }))
            await refreshAfter()
          } else if (action === 'test') {
            setBusyKey('test', key, true)
            setTests((prev) => ({ ...prev, [key]: null }))
            try {
              const testForm = parseForm(form)
              const result = await postJson('/test', {
                key,
                thinking: form.thinking !== false,
                effort: form.effort || null,
                temperature: testForm.temperature,
                topP: testForm.topP,
                topK: testForm.topK,
                minP: testForm.minP,
                repetitionPenalty: testForm.repetitionPenalty,
              })
              setTests((prev) => ({ ...prev, [key]: result }))
            } catch (error) {
              setTests((prev) => ({ ...prev, [key]: { error: error.message } }))
            }
          } else if (action === 'copy') {
            const text = entry.yamlText ?? ''
            await navigator.clipboard.writeText(text)
            showToast(t('copied'))
          } else if (action === 'export') {
            const text = entry.yamlText ?? ''
            const blob = new Blob([text], { type: 'text/yaml;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = entry.configFile
            document.body.appendChild(anchor)
            anchor.click()
            anchor.remove()
            URL.revokeObjectURL(url)
          }
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        } finally {
          if (!keepBusy) {
            setBusyKey(action === 'apply' ? 'apply' : action === 'restore' ? 'restore' : action === 'load' ? 'load' : action === 'hot' ? 'hot' : action === 'test' ? 'test' : 'apply', key, false)
            if (action === 'apply') setBusy((prev) => ({ ...prev, apply: { ...(prev.apply ?? {}), [key]: false } }))
          }
        }
      }

      // 启动 WSL：只拉虚拟机，不启动 Radiance、不加载模型
      const wslStart = () => {
        void (async () => {
          setBusy((prev) => ({ ...prev, wslStart: true }))
          showToast(t('wslStartToast'))
          try {
            const result = await postJson('/wsl-start', {})
            await refreshAfter()
            showToast(result?.running === false ? `${t('error')}: WSL` : t('wslStarted'))
            setTimeout(() => { void refreshAfter() }, 1500)
          } catch (e) {
            showToast(`${t('error')}: ${e.message}`, false)
          } finally {
            setBusy((prev) => ({ ...prev, wslStart: false }))
          }
        })()
      }

      // 关闭 WSL：shutdown 虚拟机（引擎跟着死；无存档等待——要存档用「停止服务」）
      const wslStop = () => {
        void (async () => {
          setBusy((prev) => ({ ...prev, wslStop: true }))
          showToast(t('wslStopToast'))
          try {
            const result = await postJson('/wsl-stop', {})
            setStatus((prev) => (prev ? { ...prev, online: false, model: null, modelState: null, wslRunning: false } : prev))
            await refreshAfter()
            showToast(result?.running === true ? `${t('error')}: WSL` : t('wslStopped'))
            setTimeout(() => { void refreshAfter() }, 1500)
          } catch (e) {
            showToast(`${t('error')}: ${e.message}`, false)
          } finally {
            setBusy((prev) => ({ ...prev, wslStop: false }))
          }
        })()
      }

      const stopService = async () => {
        try {
          setBusy((prev) => ({ ...prev, stop: true }))
          showToast(t('stopping'))
          await postJson('/stop', {})
          showToast(t('unloaded'))
          await refreshAfter()
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        } finally {
          setBusy((prev) => ({ ...prev, stop: false }))
        }
      }

      const startService = async () => {
        try {
          setBusy((prev) => ({ ...prev, start: true }))
          startAt.current = Date.now()
          showToast(t('starting'))
          await postJson('/start', {})
          await refreshAfter()
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        } finally {
          setBusy((prev) => ({ ...prev, start: false }))
        }
      }

      const restoreAll = async () => {
        try {
          await postJson('/restore', { all: true })
          setForms((prev) => {
            const next = { ...prev }
            for (const entry of settings?.models ?? []) {
              next[entry.key] = {
                context: String(entry.baseline.context),
                kvResident: String(entry.baseline.kvResident),
                concurrency: String(entry.baseline.concurrency),
                speculative: String(entry.baseline.speculative ?? ''),
                maxTokens: String(entry.baseline.maxTokens ?? ''),
                hostPoolMib: String(entry.baseline.hostPoolMib ?? ''),
                prefixCacheMib: String(entry.baseline.prefixCacheMib ?? ''),
                temperature: String(entry.baseline.temperature ?? ''),
                topP: String(entry.baseline.topP ?? ''),
                topK: String(entry.baseline.topK ?? ''),
                minP: String(entry.baseline.minP ?? ''),
                repetitionPenalty: String(entry.baseline.repetitionPenalty ?? ''),
                visionTower: String(entry.baseline.visionTower ?? 'ram'),

                kvDtype: entry.baseline.kvDtype,
                thinking: entry.baseline.thinking !== false,
                effort: entry.baseline.effort ?? '',
                kvTouched: true,
              }
            }
            return next
          })
          showToast(t('restoredAll'))
          await refreshAfter()
        } catch (error) {
          showToast(`${t('error')}: ${error.message}`, false)
        }
      }

      const kvRatio = status?.kvTokensTotal > 0 && Number.isFinite(status?.kvTokensUsed)
        ? Math.min(1, status.kvTokensUsed / status.kvTokensTotal)
        : 0
      const elapsed = startAt.current ? Math.floor((Date.now() - startAt.current) / 1000) : 0
      // 进度条统一由宿主任务进度驱动（信号驱动的阶段切换 + 按预估加权的百分比）：
      // progress 带模型 key → 显示在该模型卡片上；不带 key（引擎/WSL 级操作）→ 显示在服务卡片上。
      const prog = status?.progress ?? null
      const modelProg = prog && prog.key != null ? prog : null
      const serviceProg = prog && prog.key == null ? prog : null
      const installMissing = installInfo ? installInfo.items.filter((item) => !item.ok) : []
      const installLog = installStatus?.logTail?.length ? installStatus.logTail : (installInfo?.logTail ?? [])

      return h('div', { className: 'q4c-page' },
        h('h1', { className: 'q4c-h1' }, t('title')),
        h('div', { className: 'q4c-sub' }, t('subtitle')),

        /* 一键安装 / 环境检测卡片 */
        h('div', { className: 'q4c-card' },
          h('div', { className: 'q4c-card-head' },
            h('span', { className: 'q4c-card-title' }, t('installTitle')),
            installStatus?.running ? h('span', { className: 'q4c-badge', 'data-warn': 'true' }, t('installRunning')) : null,
            installInfo
              ? h('span', { className: 'q4c-badge', 'data-on': installMissing.length === 0 ? 'true' : 'false' },
                installMissing.length === 0 ? t('installNoMissing') : t('installMissing', { n: installMissing.length }))
              : null,
          ),
          h('div', { className: 'q4c-hint', style: { margin: 0 } }, t('installDesc')),
          installStatus && installStatus.installer === false
            ? h('div', { className: 'q4c-hint', style: { marginTop: 4, color: '#d9534f' } }, t('installInstallerMissing'))
            : null,
          h('div', { className: 'q4c-btnrow' },
            h('button', { type: 'button', className: 'q4c-btn', disabled: installChecking, onClick: () => { void checkInstall() } },
              installChecking ? h('span', { className: 'q4c-spinner' }) : null,
              installChecking ? t('installChecking') : t('installDetect')),
            installInfo && installMissing.length > 0
              ? h('button', {
                type: 'button', className: 'q4c-btn', 'data-primary': 'true',
                disabled: installStatus?.running === true || installStatus?.installer === false || installChecking,
                onClick: () => setInstallConfirm(true),
              }, t('installGo'))
              : null,
          ),
          installInfo
            ? h('div', { style: { marginTop: 8 } },
              installInfo.items.map((item) => h('div', { key: item.key, style: { fontSize: 12.5, lineHeight: 1.9 } },
                h('span', { className: 'q4c-badge', 'data-on': item.ok ? 'true' : 'false', style: { marginRight: 6 } }, item.ok ? t('inst_ok') : t('inst_missing')),
                t(`inst_${item.key}`),
              )),
              installInfo.wslListed === false
                ? h('div', { className: 'q4c-hint', style: { marginTop: 4 } }, t('instNeedWsl'))
                : null,
            )
            : null,
          installConfirm
            ? h('div', { className: 'q4c-test-out', style: { marginTop: 10 } },
              t('installConfirm'),
              h('div', { className: 'q4c-btnrow', style: { marginTop: 8 } },
                h('button', { type: 'button', className: 'q4c-btn', 'data-primary': 'true', onClick: () => { void runInstall() } }, t('installYes')),
                h('button', { type: 'button', className: 'q4c-btn', onClick: () => setInstallConfirm(false) }, t('installCancel')),
              ),
            )
            : null,
          installStatus?.state?.rebootPending
            ? h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('installReboot'))
            : null,
          h(LogViewer, { t, installLog, wslRunning: status?.wslRunning }),
        ),

        /* 服务卡片 */
        h('div', { className: 'q4c-card' },
          h('div', { className: 'q4c-card-head' },
            h('span', { className: 'q4c-card-title' }, t('service')),
            h('span', {
              className: 'q4c-badge',
              'data-on': status?.wslRunning ? 'true' : 'false',
              title: status?.wslRunning ? 'WSL 运行中' : 'WSL 已关闭',
            },
              h('span', { className: 'q4c-dot', 'data-on': status?.wslRunning ? 'true' : 'false' }),
              'WSL',
            ),
            h('span', {
              className: 'q4c-badge',
              'data-on': status?.online ? 'true' : 'false',
              title: status?.online ? 'Radiance 运行中' : 'Radiance 已关闭',
            },
              h('span', { className: 'q4c-dot', 'data-on': status?.online ? 'true' : 'false' }),
              'Radiance',
            ),
            status?.model
              ? h('span', { className: 'q4c-badge' }, status.model)
              : status?.online
                ? h('span', { className: 'q4c-badge' }, t('engineNoModel'))
                : null,
          ),
          status?.online
            ? h(React.Fragment, null,
              h('div', { className: 'q4c-stats' },
                h('div', { className: 'q4c-stat' }, t('version'), h('b', null, status.version ?? '–')),
                h('div', { className: 'q4c-stat' }, t('uptime'), h('b', null, formatUptime(status.uptimeS))),
                h('div', { className: 'q4c-stat' }, t('inFlight'), h('b', null, `${status.inFlight ?? 0} / ${status.maxInFlight ?? '–'}`)),
                h('div', { className: 'q4c-stat' }, t('waiting'), h('b', null, String(status.waiting ?? 0))),
                h('div', { className: 'q4c-stat' }, t('cacheHit'), h('b', null, status.prefixHitRate != null ? `${(status.prefixHitRate * 100).toFixed(1)}%` : '–')),
                h('div', { className: 'q4c-stat' }, t('prefill'),
                  genPhase === 'prefill' ? h('span', { className: 'q4c-spinner', style: { marginLeft: 4 } }) : null,
                  h('b', null, status.prefillTps ? `${status.prefillTps.toFixed(1)} tok/s` : '–')),
                h('div', { className: 'q4c-stat' }, t('decode'),
                  genPhase === 'decode' ? h('span', { className: 'q4c-spinner', style: { marginLeft: 4 } }) : null,
                  h('b', null, status.decodeTps ? `${status.decodeTps.toFixed(1)} tok/s` : '–')),
                h('div', { className: 'q4c-stat' }, t('device'), h('b', null, status.deviceName ?? '–')),
                h('div', { className: 'q4c-stat' }, t('vram'), h('b', null, `${formatBytes(status.vramUsedBytes ?? 0)} / ${formatBytes(status.vramBytes ?? 0)}`)),
                h('div', { className: 'q4c-stat' }, t('mem'), h('b', null, `${formatBytes((status.hostRamBytes ?? 0) - (status.hostMemFreeBytes ?? 0))} / ${formatBytes(status.hostRamBytes ?? 0)}`)),
                h('div', { className: 'q4c-stat' }, t('memWsl'), h('b', null, `${formatBytes(status.wslMemUsedBytes ?? 0)} / ${formatBytes(status.wslMemTotalBytes ?? 0)}`)),
              ),
              h('div', { className: 'q4c-stat' },
                `${t('kvUsage')}: ${formatNumber(status.kvTokensUsed)} / ${formatNumber(status.kvTokensTotal)} tokens`,
                h('div', { className: 'q4c-bar' }, h('div', { style: { width: `${(kvRatio * 100).toFixed(1)}%` } })),
              ),
              h('div', { className: 'q4c-hint', style: { marginTop: 6 } }, t('statsNote')),
              status.inFlight > 0 && status.lastReqCacheRatio != null && status.lastReqCacheRatio < 0.5
                ? h('div', { className: 'q4c-hint', style: { marginTop: 4 } },
                  t('coldPrefill', { pct: (status.lastReqCacheRatio * 100).toFixed(0) }))
                : null,
            )
            : h('div', { className: 'q4c-hint' }, t('offline')),
          // 引擎/WSL 级操作的进度条（启动/停止 Radiance、启动/关闭 WSL）。
          serviceProg
            ? h('div', { style: { marginTop: 10 } },
              h('div', { style: { fontSize: 12.5, marginBottom: 4, display: 'flex', justifyContent: 'space-between' } },
                h('span', null, t(`phase${serviceProg.phase}`)),
                h('b', null, `${serviceProg.pct}% · ${t('progElapsed', { s: serviceProg.elapsedS ?? 0 })}`),
              ),
              h('div', { className: 'q4c-bar' }, h('div', { style: { width: `${serviceProg.pct}%` } })),
            )
            : null,
          h('div', { className: 'q4c-btnrow' },
            status?.online
              ? h('button', {
                type: 'button',
                className: 'q4c-btn',
                'data-danger': 'true',
                disabled: busy.stop === true || serviceProg?.kind === 'unload',
                onClick: stopService,
              }, busy.stop === true || serviceProg?.kind === 'unload' ? h('span', { className: 'q4c-spinner' }) : null,
                busy.stop === true || serviceProg?.kind === 'unload' ? t('stopping') : t('stopService'))
              : h('button', {
                type: 'button',
                className: 'q4c-btn',
                'data-primary': 'true',
                disabled: busy.start === true || serviceProg?.kind === 'engine-start',
                title: t('startServiceHint'),
                onClick: startService,
              }, busy.start === true || serviceProg?.kind === 'engine-start' ? h('span', { className: 'q4c-spinner' }) : null,
                busy.start === true || serviceProg?.kind === 'engine-start'
                  ? `${t('starting')} ${t('startElapsed', { s: elapsed })}`
                  : t('startService')),
            h('button', {
              type: 'button',
              className: 'q4c-btn',
              disabled: busy.wslStart === true || serviceProg?.kind === 'wsl-start',
              title: t('wslStartHint'),
              onClick: wslStart,
            }, busy.wslStart === true || serviceProg?.kind === 'wsl-start' ? h('span', { className: 'q4c-spinner' }) : null, t('wslStart')),
            h('button', {
              type: 'button',
              className: 'q4c-btn',
              disabled: busy.wslStop === true || serviceProg?.kind === 'wsl-stop',
              title: t('wslStopHint'),
              onClick: wslStop,
            }, busy.wslStop === true || serviceProg?.kind === 'wsl-stop' ? h('span', { className: 'q4c-spinner' }) : null, t('wslStop')),
          ),
          status?.online
            ? h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('stopUnloadHint'))
            : null,
        ),

        /* 权重分布账本卡：内存+显存总额条 + 硬盘行 */
        (() => {
          const total = (status?.hostRamBytes ?? 0) + (status?.vramBytes ?? 0)
          const vramUsed = status?.vramUsedBytes ?? 0
          const ramUsed = Math.max(0, (status?.hostRamBytes ?? 0) - (status?.hostMemFreeBytes ?? 0))
          const vramPct = total > 0 ? (vramUsed / total) * 100 : 0
          const ramPct = total > 0 ? (ramUsed / total) * 100 : 0
          const fmt = (b) => (b == null ? '–' : `${(b / 2 ** 30).toFixed(1)} GB`)
          const dot = (color) => h('span', { style: { width: 10, height: 10, borderRadius: 2, background: color, display: 'inline-block', flex: 'none' } })
          return h('div', { className: 'q4c-card' },
            h('div', { className: 'q4c-card-head' }, h('span', { className: 'q4c-card-title' }, t('memTitle'))),
            h('div', {
              style: { display: 'flex', height: 14, background: 'var(--dsw-alias-border-l2, #333)', borderRadius: 3, overflow: 'hidden' },
              title: `${fmt(total)}`,
            },
              h('div', { style: { width: `${vramPct}%`, background: 'var(--dsw-alias-accent-primary, #4a8fe2)' }, title: `${t('memVram')} ${fmt(vramUsed)}` }),
              h('div', { style: { width: `${ramPct}%`, background: '#3ba55d' }, title: `${t('memRam')} ${fmt(ramUsed)}` }),
            ),
            h('div', { style: { display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap', fontSize: 12.5 } },
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } }, dot('var(--dsw-alias-accent-primary, #4a8fe2)'),
                `${t('memVram')} ${fmt(vramUsed)} / ${fmt(status?.vramBytes)}`),
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } }, dot('#3ba55d'),
                `${t('memRam')} ${fmt(ramUsed)} / ${fmt(status?.hostRamBytes)}`),
              h('span', null,
                `${t('memDisk')} ${status?.modelFootprint ? fmt(status.modelFootprint.bytes) : '–'}${status?.modelFootprint?.count ? t('memDiskTotal', { n: status.modelFootprint.count }) : ''}`),
            ),
            h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('memHint')),
          )
        })(),

        /* API 接入卡：local / lan 互斥开关 + 复制 */
        h('div', { className: 'q4c-card' },
          h('div', { className: 'q4c-card-head' }, h('span', { className: 'q4c-card-title' }, t('apiTitle'))),
          ...[['local', status?.baseUrls?.local], ['lan', status?.baseUrls?.lan]].map(([which, u]) =>
            h('div', { key: which, style: { display: 'flex', gap: 8, alignItems: 'center', margin: '6px 0' } },
              h('button', {
                type: 'button',
                className: 'q4c-btn',
                'data-primary': (status?.baseWhich ?? 'local') === which ? 'true' : 'false',
                disabled: !u || (status?.baseWhich ?? 'local') === which,
                onClick: () => {
                  void (async () => {
                    try {
                      const r = await postJson('/set-base', { which })
                      showToast(t('apiSet', { u: r.baseURL }))
                      await refreshAfter()
                    } catch (e) { showToast(`${t('error')}: ${e.message}`, false) }
                  })()
                },
              }, (status?.baseWhich ?? 'local') === which ? t('apiActive') : t('apiUse')),
              h('span', { style: { fontSize: 12.5, minWidth: 120, color: 'var(--dsw-alias-label-tertiary)' } },
                which === 'local' ? t('apiBase') : t('apiLan')),
              h('code', { style: { fontSize: 12.5, flex: 1, overflowWrap: 'anywhere' } }, u ?? '–'),
              h('button', {
                type: 'button',
                className: 'q4c-btn',
                onClick: () => { void navigator.clipboard.writeText(u ?? ''); showToast(t('copied')) },
              }, t('copyBtn')),
            )),
          h('div', { className: 'q4c-hint', style: { marginTop: 8 } }, t('apiFmtChat')),
          h('div', { className: 'q4c-hint' }, t('apiFmtComp')),
          h('div', { className: 'q4c-hint' }, t('apiFmtModels')),
        ),

        /* 加载失败诊断卡 */
        diag && settings
          ? h(DiagCard, { t, status, diag, entry: settings.models.find((m) => m.key === diag.key) })
          : null,

        /* 模型卡片：选择框 + 选中模型的设置（两张卡折叠成一张，省地方） */
        settings
          ? (() => {
              const residentModel = settings.models.find((m) => status?.online === true && status?.model === m.name)
              const sel = settings.models.find((m) => m.key === selKey) ?? residentModel ?? settings.models[0]
              const card = (entry) =>
                h(ModelCard, {
                  key: entry.key,
                  t,
                  entry: {
                    ...entry,
                    kvDtypes: settings.kvDtypes,
                    efforts: settings.efforts,
                  },
                  status,
                  form: forms[entry.key] ?? { context: '', kvResident: '', concurrency: '', speculative: '', maxTokens: '', hostPoolMib: '', prefixCacheMib: '', visionTower: 'ram', kvDtype: 'i8', thinking: true, effort: '' },
                  onFormChange: (field, value) => onFormChange(entry.key, field, value),
                  onAction: (action, payload) => onAction(entry.key, action, payload),
                  busy: {
                    apply: busy.apply?.[entry.key] === true,
                    restore: busy.restore?.[entry.key] === true,
                    load: busy.load?.[entry.key] === true,
                    hot: busy.hot?.[entry.key] === true,
                    test: busy.test?.[entry.key] === true,
                  },
                  pendingPhase: pending?.key === entry.key ? pending.phase : null,
                  loadProgress: modelProg && modelProg.key === entry.key ? modelProg : null,
                  testResult: tests[entry.key] ?? null,
                })
              return [
                h('div', { key: 'pick', className: 'q4c-card' },
                  h('div', { className: 'q4c-inline' },
                    h('span', { className: 'q4c-label' }, t('modelPick')),
                    h('select', {
                      className: 'q4c-select',
                      value: sel.key,
                      onChange: (event) => setSelKey(event.target.value),
                    }, settings.models.map((m) =>
                      h('option', { key: m.key, value: m.key },
                        `${m.label}${status?.online === true && status?.model === m.name ? ` · ${t('residentTag')}` : ''}`))),
                  ),
                  h('div', { className: 'q4c-hint', style: { marginTop: 6 } }, t('modelPickHint')),
                ),
                card(sel),
              ]
            })()
          : h('div', { className: 'q4c-card' }, h('span', { className: 'q4c-spinner' }), t('refresh')),

        /* 底部操作 */
        h('div', { className: 'q4c-btnrow', style: { marginTop: 4 } },
          h('button', { type: 'button', className: 'q4c-btn', onClick: restoreAll }, t('restoreAll')),
          h('button', { type: 'button', className: 'q4c-btn', onClick: () => void refreshAfter() }, t('refresh')),
        ),

        toast
          ? h('div', { className: 'q4c-toast', 'data-ok': toast.ok ? 'true' : 'false' }, toast.text)
          : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ensureStyles()
        const t = bindLocale(ctx)

        ctx.effect(() => () => {
          document.getElementById(STYLE_ID)?.remove()
        }, 'qwen4-console: style')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 12, locale: NS, label: () => t('panel') },
            PanelIcon,
          ),
        )

        ctx.slots.inject('sidebar.panellist.trailing', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist.trailing', id: PANEL_ID, order: 12, locale: NS },
            (props) => h(SidebarTrailing, { ...props, t }),
          ),
        )

        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: PANEL_ID, locale: NS },
            (props) => h(ConsolePage, { ...props, t }),
          ),
        )
      },
    }
  },
})
