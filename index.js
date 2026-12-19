/**
 * Host half of the `qwen4-console` bundle.
 *
 * 调试台的后端：把 WSL 里 Radiance 2.9 引擎（http://127.0.0.1:8000）和两份
 * 模型 yaml 配置接到客户端页面后面。所有跨进程动作都发生在这一半：
 *
 *   GET  /_qwen4-console/status        → 探测 Radiance 运行状态（/health、
 *                                        /v1/models、/server_info、/stats）
 *   GET  /_qwen4-console/settings      → 两份 yaml 的当前值 + 页面保存值 + 基线
 *   POST /_qwen4-console/save          → 只保存页面设置（不写 yaml）
 *   POST /_qwen4-console/apply         → 把设置写回 yaml（保注释的行内替换），
 *                                        可选立即重启生效
 *   POST /_qwen4-console/restore       → 页面设置回到最初基线
 *   POST /_qwen4-console/start         → wsl 里拉起 Radiance（start-radiance-bg.sh）；
 *                                        不带 key = 只拉引擎不加载模型（跳过预热，yaml preload:false）；
 *                                        带 key = 加载该模型（引擎在跑且认识它 → 原地唤醒；否则用它自己的配置重启）
 *   POST /_qwen4-console/stop          → 优雅停止（stop-radiance-graceful.sh，
 *                                        等前缀缓存存档，最长 180s）
 *   POST /_qwen4-console/switch        → 停掉当前、用选中模型的配置启动
 *   POST /_qwen4-console/hot-concurrency → POST /admin/models/:name/max-in-flight 热调并发
 *   POST /_qwen4-console/test          → 发一条真实 chat 请求验证思考开关/强度
 *
 * yaml 文件通过 UNC 路径 \\wsl.localhost\Ubuntu-24.04\opt\*.yaml 直接读写，
 * 保留原有注释与排版；只替换 max-model-len / kv-resident / max-num-seqs /
 * kv-cache-dtype 四行的值。页面状态存 ~/.dsh/qwen4-console/state.json。
 *
 * 基线（“还原”目标）= 2026-12-15 建台时两份 yaml 的真实值：
 *   iq4r: max-model-len 512000, kv-resident 512000, max-num-seqs 1, kv-cache-dtype i6r, host-pool 8192, prefix-cache 2048, vision-tower ram
 *   iq3r: max-model-len 1048576, kv-resident 1048576, max-num-seqs 1, kv-cache-dtype i4r, host-pool 10240, prefix-cache 2048, vision-tower ram
 */

import { freemem, homedir, networkInterfaces, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const TAG = '[qwen4-console]'
const ROUTE_PREFIX = '/_qwen4-console'
const DISTRO = 'Ubuntu-24.04'
const WSL_OPT = '\\\\wsl.localhost\\Ubuntu-24.04\\opt'
const RAD = 'http://127.0.0.1:8000'

/** 两个模型的固定档案：key、Radiance 模型名、配置文件、权重文件。 */
const MODELS = [
  {
    key: 'iq4r',
    name: 'qwen4-iq4r-uncensored',
    label: 'IQ4R',
    configFile: 'qwen4-uncensored-iq4r.yaml',
    modelFile: '/opt/models/qwen4-35b-a3b-uncensored-iq4r-v4.rad',
  },
  {
    key: 'iq3r',
    name: 'qwen4-iq3r-uncensored-df2',
    label: 'IQ3R',
    configFile: 'qwen4-uncensored-iq3r-df2.yaml',
    modelFile: '/opt/models/qwen4-35b-a3b-uncensored-iq3r-v4-df2.rad',
  },
]

/** 还原基线：2026-12-16 用户调定后的默认参数（当前这套配置）。 */
const BASELINE = {
  iq4r: { context: 512000, kvResident: 512000, concurrency: 1, speculative: 2, maxTokens: 32768, hostPoolMib: 8192, prefixCacheMib: 2048, visionTower: 'ram', kvDtype: 'i6r', thinking: true, effort: 'xhigh', temperature: 1.0, topP: 0.95, topK: 20, minP: 0.0, repetitionPenalty: 1.0 },
  iq3r: { context: 1048576, kvResident: 1048576, concurrency: 1, speculative: 3, maxTokens: 32768, hostPoolMib: 10240, prefixCacheMib: 2048, visionTower: 'ram', kvDtype: 'i4r', thinking: true, effort: 'xhigh', temperature: 1.0, topP: 0.95, topK: 20, minP: 0.0, repetitionPenalty: 1.0 },
}

/** KV 量化档位，按位宽从低到高。 */
const KV_DTYPES = ['i4r', 'i6r', 'fp8', 'i8', 'bf16']
/** 思考强度档位，从低到高（none=关闭，由思考开关承担）。 */
const EFFORTS = ['minimal', 'low', 'high', 'xhigh']

const CONTEXT_MIN = 1024
const CONTEXT_MAX = 1048576
const CONCURRENCY_MIN = 1
const CONCURRENCY_MAX = 32
const SPECULATIVE_MIN = 0
const SPECULATIVE_MAX = 16
const MAXTOKENS_MIN = 512
const MAXTOKENS_MAX = 131072
const HOSTPOOL_MIN = 0
const HOSTPOOL_MAX = 32768
const PREFIX_MIN = 256
const PREFIX_MAX = 8192
const TEMPERATURE_MIN = 0
const TEMPERATURE_MAX = 2
const TOPP_MIN = 0
const TOPP_MAX = 1
const TOPK_MIN = 0
const TOPK_MAX = 1024
const MINP_MIN = 0
const MINP_MAX = 1
const REPPEN_MIN = 0.1
const REPPEN_MAX = 2


/* ------------------------------------------------------------------ *
 * 页面状态持久化
 * ------------------------------------------------------------------ */

function dshHome() {
  return process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || homedir(), '.dsh')
}

function statePath() {
  return join(dshHome(), 'qwen4-console', 'state.json')
}

function readState() {
  try {
    const raw = JSON.parse(readFileSync(statePath(), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function writeState(state) {
  const file = statePath()
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
}

/* 调试日志：写到 ~/.dsh/qwen4-console/debug.log（WSL 启停排障用，可随时清空）。 */
function debugLog(line) {
  try {
    const dir = join(dshHome(), 'qwen4-console')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'debug.log'), `${new Date().toISOString()} ${line}\n`)
  } catch { /* 写不了就算了 */ }
}

/* ------------------------------------------------------------------ *
 * 插件内置安装器：缺失检测 / 安装状态 / 一键启动
 * ------------------------------------------------------------------ */

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const INSTALLER_DIR = join(PLUGIN_DIR, 'installer')
const INSTALLER_SCRIPT = join(INSTALLER_DIR, 'install.ps1')

const WSL_FILE_CHECK = [
  'if [ -e /opt/run-radiance.sh ]; then echo scripts=1; else echo scripts=0; fi',
  'if [ -e /opt/start-radiance-bg.sh ]; then echo scripts2=1; else echo scripts2=0; fi',
  'if [ -e /opt/stop-radiance-graceful.sh ]; then echo scripts3=1; else echo scripts3=0; fi',
  'if [ -e /opt/qwen4-uncensored-iq4r.yaml ]; then echo yamlIq4r=1; else echo yamlIq4r=0; fi',
  'if [ -e /opt/qwen4-uncensored-iq3r-df2.yaml ]; then echo yamlIq3r=1; else echo yamlIq3r=0; fi',
  'if [ -e /opt/rocm/bin/rocminfo ]; then echo rocm=1; else echo rocm=0; fi',
  'if [ -e /opt/radiance29/CMakeLists.txt ]; then echo source=1; else echo source=0; fi',
  'if [ -e /opt/radiance29/build-clang/bin/radiance ]; then echo engine=1; else echo engine=0; fi',
  'if [ "$(stat -c%s /opt/models/qwen4-35b-a3b-uncensored-iq4r-v4.rad 2>/dev/null)" = "42733756416" ]; then echo modelIq4r=1; else echo modelIq4r=0; fi',
  'if [ "$(stat -c%s /opt/models/qwen4-35b-a3b-uncensored-iq3r-v4-df2.rad 2>/dev/null)" = "38763888640" ]; then echo modelIq3r=1; else echo modelIq3r=0; fi',
].join('\n')

function installDataPath(name) {
  return join(dshHome(), 'qwen4-console', name)
}

function readInstallState() {
  try {
    const parsed = JSON.parse(readFileSync(installDataPath('install-state.json'), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function publicInstallState(state) {
  if (!state || typeof state !== 'object') return null
  return {
    downloadDir: state.downloadDir ?? null,
    installDir: state.installDir ?? null,
    done: state.done && typeof state.done === 'object' ? state.done : {},
    rebootPending: state.rebootPending === true,
    reboots: Number.isFinite(Number(state.reboots)) ? Number(state.reboots) : 0,
  }
}

/** 安装器 PID 还活着就算安装中（安装器启动时写 install.lock，进程结束后自然失效）。 */
function installRunning() {
  try {
    const pid = Number.parseInt(readFileSync(installDataPath('install.lock'), 'utf8').trim(), 10)
    if (!Number.isFinite(pid) || pid <= 0) return false
    try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
  } catch {
    return false
  }
}

function installLogTail(maxLines = 14) {
  try {
    const lines = readFileSync(installDataPath('install.log'), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
    return lines.slice(-maxLines)
  } catch {
    return []
  }
}

function installStatusPayload() {
  return {
    installer: existsSync(INSTALLER_SCRIPT),
    running: installRunning(),
    state: publicInstallState(readInstallState()),
    logTail: installLogTail(),
  }
}

function decodeWslList(buffer) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer ?? ''))
  return raw.toString('utf16le')
}

/** 只读检测：WSL/ROCm/源码/引擎/模型/Windows 脚本/DSH provider 缺什么。 */
async function detectInstall() {
  const state = readInstallState()
  let wslListed = false
  try {
    const { stdout } = await execFileAsync('wsl.exe', ['-l', '-q'], {
      timeout: 8000, windowsHide: true, encoding: 'buffer',
    })
    wslListed = decodeWslList(stdout).split(/\r?\n/).some((name) => name.trim().toLowerCase() === DISTRO.toLowerCase())
  } catch { /* WSL 没装 */ }

  let checks = null
  let wslError = null
  if (wslListed) {
    try {
      const { stdout } = await execFileAsync('wsl.exe', ['-d', DISTRO, '-u', 'root', '--', 'bash', '-c', WSL_FILE_CHECK], {
        timeout: 90000, windowsHide: true,
      })
      checks = {}
      for (const line of String(stdout ?? '').split(/\r?\n/)) {
        const m = line.match(/^([A-Za-z0-9]+)=([01])$/)
        if (m) checks[m[1]] = m[2] === '1'
      }
    } catch (error) {
      wslError = error instanceof Error ? error.message : String(error)
    }
  }

  const wslCheck = (name) => wslListed && checks !== null && checks[name] === true
  const installDir = typeof state?.installDir === 'string' ? state.installDir : null
  const winScriptsCandidates = []
  if (installDir) winScriptsCandidates.push(join(installDir, 'Radiance', 'radiance-start.ps1'))
  winScriptsCandidates.push(join(process.env.USERPROFILE || homedir(), 'Radiance', 'radiance-start.ps1'))
  const winScriptsOk = winScriptsCandidates.some((candidate) => existsSync(candidate))
  let providerOk = false
  try {
    providerOk = /llm-pi-ai-radiance/.test(readFileSync(profilePatchPath(), 'utf8'))
  } catch { /* 缺 */ }

  const items = [
    { key: 'wsl', ok: wslListed },
    { key: 'wslFiles', ok: wslCheck('scripts') && wslCheck('scripts2') && wslCheck('scripts3') && wslCheck('yamlIq4r') && wslCheck('yamlIq3r') },
    { key: 'rocm', ok: wslCheck('rocm') },
    { key: 'source', ok: wslCheck('source') },
    { key: 'engine', ok: wslCheck('engine') },
    { key: 'modelIq4r', ok: wslCheck('modelIq4r') },
    { key: 'modelIq3r', ok: wslCheck('modelIq3r') },
    { key: 'winScripts', ok: winScriptsOk },
    { key: 'provider', ok: providerOk },
  ]

  return {
    checkedAt: Date.now(),
    wslListed,
    wslError,
    items,
    installer: existsSync(INSTALLER_SCRIPT),
    state: publicInstallState(state),
    running: installRunning(),
    logTail: installLogTail(),
  }
}

/** 拉起插件内置安装器（它自己会请求管理员权限，并在独立窗口里询问目录/显示进度）。 */
async function startInstall() {
  if (!existsSync(INSTALLER_SCRIPT)) {
    throw Object.assign(new Error('插件里缺少安装脚本：installer/install.ps1'), { statusCode: 500 })
  }
  if (installRunning()) return { ok: true, started: false, alreadyRunning: true }
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALLER_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  }).unref()
  debugLog('install: installer launched')
  return { ok: true, started: true }
}

/* ------------------------------------------------------------------ *
 * yaml 读取 / 行内替换写回（保留注释）
 * ------------------------------------------------------------------ */

function yamlPathFor(model) {
  return join(WSL_OPT, model.configFile)
}

/** profile 的 cordis.patch.yml（DSH 界面显示上下文长度的来源）。 */
function profilePatchPath() {
  return join(
    process.env.DSH_PROFILE_DIR || join(dshHome(), 'profiles', process.env.DSH_PROFILE || 'desktop'),
    'cordis.patch.yml',
  )
}

/** 读 provider 配置里该模型当前生效的 contextWindow / maxTokens。 */
function parseProviderModel(model) {
  try {
    const text = readFileSync(profilePatchPath(), 'utf8')
    const cw = text.match(new RegExp(`id:\\s*${model.name}\\b[\\s\\S]{0,400}?contextWindow:\\s*(\\d+)`))
    const mt = text.match(new RegExp(`id:\\s*${model.name}\\b[\\s\\S]{0,400}?maxTokens:\\s*(\\d+)`))
    return {
      contextWindow: cw ? Number(cw[1]) : null,
      maxTokens: mt ? Number(mt[1]) : null,
    }
  } catch {
    return { contextWindow: null, maxTokens: null }
  }
}

/** 把 provider 配置里该模型的 contextWindow / maxTokens 同步成新的值。 */
function syncProviderModel(model, fields = {}) {
  const file = profilePatchPath()
  try {
    let text = readFileSync(file, 'utf8')
    let changed = false
    if (fields.contextWindow !== undefined) {
      const re = new RegExp(`(id:\\s*${model.name}\\b[\\s\\S]{0,400}?contextWindow:\\s*)\\d+`)
      if (re.test(text)) {
        const next = text.replace(re, `$1${fields.contextWindow}`)
        if (next !== text) { text = next; changed = true }
      }
    }
    if (fields.maxTokens !== undefined) {
      const re = new RegExp(`(id:\\s*${model.name}\\b[\\s\\S]{0,400}?maxTokens:\\s*)\\d+`)
      if (re.test(text)) {
        const next = text.replace(re, `$1${fields.maxTokens}`)
        if (next !== text) { text = next; changed = true }
      }
    }
    if (!changed) return false
    writeFileSync(file, text, 'utf8')
    return true
  } catch {
    return false
  }
}

/** 思考设置对应的模板 kwargs 行。模板只认 low/high/xhigh：
 *  minimal 映射为 low；关思考用 enable_thinking: false；
 *  默认（思考开、无档位）返回 null —— 什么都不发，走模板自身的默认档。 */
function thinkingKwargsLines(settings) {
  if (settings?.thinking === false) return ['enable_thinking: false']
  const effort = settings?.effort
  if (typeof effort === 'string' && effort !== '') {
    return [`reasoning_effort: ${effort === 'minimal' ? 'low' : effort}`]
  }
  return null
}

/** 把模型的思考开关与强度同步进 provider 配置（cordis.patch.yml），
 *  让调试台的选项在真实聊天里生效，而不只驱动测试请求。
 *  写入 reasoningEfforts（声明可用档位）+ compat（thinkingFormat: chat-template
 *  与静态 chatTemplateKwargs）。内容无变化时不写文件。 */
function syncProviderThinking(model, settings) {
  const file = profilePatchPath()
  try {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    const esc = model.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const entryRe = new RegExp(`^(\\s*)- id:\\s*${esc}\\s*$`)
    const start = lines.findIndex((line) => entryRe.test(line))
    if (start < 0) return false
    const dashIndent = entryRe.exec(lines[start])[1].length
    const fieldIndent = dashIndent + 2
    // 模型条目的范围：到下一个同 indentation 或更浅的行（下一个模型 / 下一个顶层条目）。
    let end = lines.length
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i]
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue
      if (line.length - line.trimStart().length <= dashIndent) { end = i; break }
    }
    const pad = ' '.repeat(fieldIndent)
    const entry = []
    for (let i = start; i < end; i++) entry.push(lines[i])
    // 移除旧的 reasoningEfforts / compat 块（连同缩进更深的子行）。
    for (let i = 0; i < entry.length; i++) {
      if (entry[i] === `${pad}reasoningEfforts:` || entry[i] === `${pad}compat:`) {
        let j = i + 1
        while (j < entry.length) {
          const next = entry[j]
          if (next.trim() === '' || next.length - next.trimStart().length > fieldIndent) j++
          else break
        }
        entry.splice(i, j - i)
        i = -1
      }
    }
    const kwargs = thinkingKwargsLines(settings)
    const block = [
      `${pad}reasoningEfforts:`,
      `${pad}  low: low`,
      `${pad}  high: high`,
      `${pad}  xhigh: xhigh`,
    ]
    if (kwargs) {
      block.push(`${pad}compat:`)
      block.push(`${pad}  thinkingFormat: chat-template`)
      block.push(`${pad}  chatTemplateKwargs:`)
      for (const kv of kwargs) block.push(`${pad}    ${kv}`)
    }
    // 插到条目最后一个非空行之后。
    let insertAt = entry.length
    while (insertAt > 0 && entry[insertAt - 1].trim() === '') insertAt--
    entry.splice(insertAt, 0, ...block)
    const next = [...lines.slice(0, start), ...entry, ...lines.slice(end)].join('\n')
    if (next === text) return false
    writeFileSync(file, next, 'utf8')
    return true
  } catch {
    return false
  }
}

function modelEntryName(text) {
  const match = text?.match(/^models:\s*\r?\n\s{2}([A-Za-z0-9_.\-]+):/m)
  return match ? match[1] : null
}

/** 从 models 块里抽取可调项；解析不到返回 null。 */
function parseTunables(text) {
  if (!text) return null
  const lines = text.split(/\r?\n/)
  let inModels = false
  const flat = {}
  for (const line of lines) {
    if (/^models:\s*(#.*)?$/.test(line)) { inModels = true; continue }
    if (inModels && /^\S/.test(line)) { inModels = false; continue }
    if (!inModels) continue
    const match = line.match(/^\s{2,6}([a-z0-9\-]+):\s*(.*)$/)
    if (!match) continue
    const key = match[1]
    const value = match[2].replace(/\s+#.*$/, '').trim()
    if (value !== '') flat[key] = value
  }
  const num = (key) => {
    const value = Number.parseInt(flat[key] ?? '', 10)
    return Number.isFinite(value) ? value : null
  }
  const flo = (key) => {
    const value = Number.parseFloat(flat[key] ?? '')
    return Number.isFinite(value) ? value : null
  }

  return {
    context: num('max-model-len'),
    kvResident: num('kv-resident'),
    concurrency: num('max-num-seqs'),
    kvDtype: flat['kv-cache-dtype'] ?? null,
    visionTower: flat['vision-tower-placement'] ?? null,
    entry: modelEntryName(text),
    modelPath: flat['model'] ?? null,
    speculative: num('num-speculative-tokens'),
    hostPoolMib: num('host-pool-mib'),
    prefixCacheMib: num('prefix-cache-mib'),
    // 采样默认值（Radiance 的 --temp/--top-k/--top-p/--min-p；yaml 键就是去横线的旗标名：temp/top-k/top-p/min-p）
    temperature: flo('temp'),
    topP: flo('top-p'),
    topK: num('top-k'),
    minP: flo('min-p'),
    repetitionPenalty: flo('repetition-penalty'),

    batchedTokens: num('max-num-batched-tokens'),
    prefixCacheMib: num('prefix-cache-mib'),
  }
}

/** 替换一行已知键的值，其余行（含注释）原样保留；没有这行时插到 model: 行后面。 */
function setYamlValue(text, key, value) {
  const re = new RegExp(`^(\\s{2,6}${key}:\\s*)\\S.*$`, 'm')
  if (!re.test(text)) {
    const anchor = /^(\s{2,6}model:\s*.*)$/m
    if (anchor.test(text)) return text.replace(anchor, (m) => `${m}\n    ${key}: ${value}`)
    return text
  }
  return text.replace(re, `$1${value}`)
}

function readModelYaml(model) {
  const file = yamlPathFor(model)
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function validateSettings(input) {
  const out = {}
  const context = Number.parseInt(input?.context, 10)
  if (Number.isFinite(context) && context >= CONTEXT_MIN && context <= CONTEXT_MAX) out.context = context
  const kvResident = Number.parseInt(input?.kvResident, 10)
  if (Number.isFinite(kvResident) && kvResident >= 0 && kvResident <= CONTEXT_MAX) out.kvResident = kvResident
  const concurrency = Number.parseInt(input?.concurrency, 10)
  if (Number.isFinite(concurrency) && concurrency >= CONCURRENCY_MIN && concurrency <= CONCURRENCY_MAX) out.concurrency = concurrency
  const speculative = Number.parseInt(input?.speculative, 10)
  if (Number.isFinite(speculative) && speculative >= SPECULATIVE_MIN && speculative <= SPECULATIVE_MAX) out.speculative = speculative
  const maxTokens = Number.parseInt(input?.maxTokens, 10)
  if (Number.isFinite(maxTokens) && maxTokens >= MAXTOKENS_MIN && maxTokens <= MAXTOKENS_MAX) out.maxTokens = maxTokens
  const hostPoolMib = Number.parseInt(input?.hostPoolMib, 10)
  if (Number.isFinite(hostPoolMib) && hostPoolMib >= HOSTPOOL_MIN && hostPoolMib <= HOSTPOOL_MAX) out.hostPoolMib = hostPoolMib
  const prefixCacheMib = Number.parseInt(input?.prefixCacheMib, 10)
  if (Number.isFinite(prefixCacheMib) && prefixCacheMib >= PREFIX_MIN && prefixCacheMib <= PREFIX_MAX) out.prefixCacheMib = prefixCacheMib

  if (KV_DTYPES.includes(input?.kvDtype)) out.kvDtype = input.kvDtype
  if (input?.visionTower === 'ram' || input?.visionTower === 'vram') out.visionTower = input.visionTower
  if (typeof input?.thinking === 'boolean') out.thinking = input.thinking
  if (input?.effort === null || input?.effort === undefined || EFFORTS.includes(input.effort)) out.effort = input.effort ?? null
  const temperature = Number(input?.temperature)
  if (Number.isFinite(temperature) && temperature >= TEMPERATURE_MIN && temperature <= TEMPERATURE_MAX) out.temperature = temperature
  const topP = Number(input?.topP)
  if (Number.isFinite(topP) && topP >= TOPP_MIN && topP <= TOPP_MAX) out.topP = topP
  const topK = Number.parseInt(input?.topK, 10)
  if (Number.isFinite(topK) && topK >= TOPK_MIN && topK <= TOPK_MAX) out.topK = topK
  const minP = Number(input?.minP)
  if (Number.isFinite(minP) && minP >= MINP_MIN && minP <= MINP_MAX) out.minP = minP
  const repetitionPenalty = Number(input?.repetitionPenalty)
  if (Number.isFinite(repetitionPenalty) && repetitionPenalty >= REPPEN_MIN && repetitionPenalty <= REPPEN_MAX) out.repetitionPenalty = repetitionPenalty
  return out
}

/* ------------------------------------------------------------------ *
 * Radiance HTTP
 * ------------------------------------------------------------------ */

async function radFetch(path, options = {}, timeoutMs = 4000) {
  const response = await fetch(RAD + path, { ...options, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`radiance ${path} → HTTP ${response.status}`)
  return response.json()
}

async function radPost(path, body, timeoutMs = 15000) {
  return radFetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, timeoutMs)
}

async function residentModelName() {
  try {
    const data = await radFetch('/v1/models', {}, 3000)
    const list = Array.isArray(data?.data) ? data.data : []
    // /v1/models 也会列出 cold/parked 的模型；只有 state=resident 才算驻留
    const first = list.find((entry) => entry?.state === 'resident' && !entry?.parent) ?? null
    return first?.id ?? null
  } catch {
    return null
  }
}

/* 引擎 HTTP 是否在线（无论有没有模型驻留）。 */
async function engineOnline() {
  try {
    await radFetch('/health', {}, 2000)
    return true
  } catch {
    return false
  }
}

/* 运行中引擎认识哪些模型名（来自它的 yaml 配置；cold 模型也在列表里）。 */
async function knownModelNames() {
  try {
    const data = await radFetch('/v1/models', {}, 3000)
    const list = Array.isArray(data?.data) ? data.data : []
    return list.filter((entry) => entry && !entry.parent).map((entry) => entry.id)
  } catch {
    return []
  }
}

/* 引擎在线但没有模型驻留：发一条 1-token 请求，Front 按需加载该模型
 * （约 1 分钟，与预热同一机制）。引擎配置里没有这个模型时会报错，由调用方换配置重启。 */
async function wakeModel(model) {
  await radPost('/v1/completions', {
    model: model.name,
    prompt: 'hi',
    max_tokens: 1,
    temperature: 0,
  }, 200000)
}

/* 局域网基址（给别的设备用）：非内部 IPv4；名字过滤掉虚拟网卡
   （WSL/VPN/蓝牙/Hyper-V 之类），物理网卡优先；全被滤掉就回退第一个 */
function lanBase() {
  try {
    const skip = /wsl|loopback|bluetooth|pseudo|vmware|virtualbox|hyper-v|docker/i
    let fallback = null
    for (const [name, list] of Object.entries(networkInterfaces())) {
      for (const i of list ?? []) {
        if (i.family === 'IPv4' && !i.internal) {
          const url = `http://${i.address}:8000/v1`
          if (!skip.test(name)) return url
          fallback ??= url
        }
      }
    }
    return fallback
  } catch { /* 拿不到就算了 */ }
  return null
}

/* WSL 内存占用：读 /proc/meminfo（一次小文件读取，开销可忽略） */
function readWslMem() {
  try {
    const text = readFileSync(join(WSL_OPT, '..', 'proc', 'meminfo'), 'utf8')
    const total = /MemTotal:\s+(\d+)/.exec(text)?.[1]
    const avail = /MemAvailable:\s+(\d+)/.exec(text)?.[1]
    if (total && avail) return { totalBytes: Number(total) * 1024, availBytes: Number(avail) * 1024 }
  } catch { /* 引擎没起或读不到就算了 */ }
  return null
}

/* ------------------------------------------------------------------ *
 * 进行中任务进度：调试台所有进度条的数据源
 *
 * 路由开始跨进程动作时 setTask；collectStatus 用自己的探测结果
 * （WSL 在跑 / 引擎 /health / 驻留模型）判定每个阶段的完成信号并
 * 算百分比。信号是「锁存」的：一旦满足，该阶段在任务剩余时间里
 * 保持完成，进度不会倒退。百分比 = 各阶段按预估秒数加权，当前
 * 阶段内按时间（卸载存档阶段还叠加缓存文件实际增长）推进。
 * ------------------------------------------------------------------ */

let activeTask = null

function setTask(kind, key = null) {
  activeTask = { kind, key, startedAt: Date.now(), doneKeys: new Set(), phaseStartedAt: {} }
  debugLog(`task: ${kind}${key ? ` ${key}` : ''} started`)
}

function clearTask(reason = '') {
  if (activeTask) {
    const t = activeTask
    debugLog(`task: ${t.kind}${t.key ? ` ${t.key}` : ''} done${reason ? ` (${reason})` : ''} ${Math.round((Date.now() - t.startedAt) / 1000)}s`)
  }
  activeTask = null
}

/** 每种任务的阶段计划：est = 预估秒数（兼作权重），done = 完成信号。 */
function taskPhases(task, signals) {
  const name = task.key ? MODELS.find((m) => m.key === task.key)?.name ?? null : null
  switch (task.kind) {
    case 'load':
      // 冷启动 = WSL + 引擎 + 权重；引擎已在跑（原地唤醒/切换）时
      // 前两个阶段的信号立即满足，锁存后直接进「加载模型」阶段。
      return [
        { key: 'Wsl', est: 25, done: signals.wslUp },
        { key: 'Engine', est: 60, done: signals.healthOnline },
        { key: 'Model', est: 90, done: name !== null && signals.residentName === name },
      ]
    case 'engine-start':
      return [
        { key: 'Wsl', est: 25, done: signals.wslUp },
        { key: 'Engine', est: 60, done: signals.healthOnline },
      ]
    case 'switch':
      // 切换模型：先停旧引擎（等存档），再拉新引擎、装新权重。
      // 阶段按顺序锁存：HealthOnline 在任务开始时就是 true（旧引擎），
      // 但 Engine 阶段要等 Save 阶段完成后才认这个信号。
      return [
        { key: 'Save', est: 130, done: !signals.healthOnline },
        { key: 'Engine', est: 60, done: signals.healthOnline },
        { key: 'Model', est: 90, done: name !== null && signals.residentName === name },
      ]
    case 'unload':
      // 优雅停止：等前缀缓存存档写完引擎才退出（最长 180s）。
      return [{ key: 'Save', est: 130, done: !signals.healthOnline }]
    case 'wsl-start':
      return [{ key: 'Wsl', est: 25, done: signals.wslUp }]
    case 'wsl-stop':
      return [{ key: 'WslDown', est: 20, done: !signals.wslUp }]
    default:
      return null
  }
}

/** 存档阶段的真实信号：prefix-cache 归档文件（含 .tmp）的实际增长。 */
function saveArchiveFrac(modelKey) {
  try {
    const text = readState().yamlCache?.[modelKey]
    if (!text) return 0
    const save = /^\s*prefix-cache-save:\s*(\S+)/m.exec(text)?.[1]
    const mib = Number.parseInt(/^\s*prefix-cache-mib:\s*(\d+)/m.exec(text)?.[1] ?? '', 10)
    if (!save || !Number.isFinite(mib) || mib <= 0) return 0
    const base = join(WSL_OPT, '..', save.replace(/^\//, ''))
    let size = 0
    for (const candidate of [base, `${base}.tmp`]) {
      try { size = Math.max(size, statSync(candidate).size) } catch { /* 文件还没生成 */ }
    }
    return Math.min(1, size / (mib * 1024 ** 2))
  } catch {
    return 0
  }
}

const TASK_MAX_MS = 600000

/** 由 collectStatus 调用：算当前任务的进度；全部阶段完成 → 清任务回 null。 */
function computeTaskProgress(signals) {
  const task = activeTask
  if (!task) return null
  if (Date.now() - task.startedAt > TASK_MAX_MS) { clearTask('timeout'); return null }
  const phases = taskPhases(task, signals)
  if (!phases || phases.length === 0) return null
  // 锁存按顺序：一个阶段只有在前面的阶段都完成后才认自己的信号，
  // 避免「信号本来就该是 true」（如切换时旧引擎还在线）造成阶段跳过。
  let allPrevDone = true
  for (const phase of phases) {
    if (phase.done && allPrevDone && !task.doneKeys.has(phase.key)) task.doneKeys.add(phase.key)
    if (!task.doneKeys.has(phase.key)) allPrevDone = false
  }
  const totalEst = phases.reduce((sum, phase) => sum + phase.est, 0)
  let accEst = 0
  let current = null
  for (const phase of phases) {
    if (task.doneKeys.has(phase.key)) { accEst += phase.est; continue }
    current = phase
    break
  }
  if (!current) { clearTask('done'); return null }
  if (task.phaseStartedAt[current.key] === undefined) task.phaseStartedAt[current.key] = Date.now()
  const elapsedInPhase = (Date.now() - task.phaseStartedAt[current.key]) / 1000
  let frac = Math.min(1, elapsedInPhase / current.est)
  // 存档阶段：缓存文件实际增长比纯计时准（写得快就少走时）。
  if (current.key === 'Save') {
    // 存档文件属于「正在停的那个引擎」：切换时 = 旧模型（residentName），
    // 服务卡「停止 Radiance」不带 key = 当前驻留模型；都不行才算不了。
    const residentKey = MODELS.find((m) => m.name === signals.residentName)?.key ?? null
    const saveKey = task.kind === 'switch' ? (residentKey ?? task.key) : (task.key ?? residentKey)
    if (saveKey) frac = Math.max(frac, saveArchiveFrac(saveKey))
  }
  const pct = Math.min(99, Math.round(((accEst + frac * current.est) / totalEst) * 99))
  return {
    kind: task.kind,
    key: task.key,
    phase: current.key,
    pct,
    elapsedS: Math.floor((Date.now() - task.startedAt) / 1000),
  }
}

let lastLoggedWslState = null
async function collectStatus() {
  const wslUp = await wslRunning()
  if (wslUp !== lastLoggedWslState) { debugLog(`status: wslRunning=${wslUp}`); lastLoggedWslState = wslUp }
  const [health, models, info, stats] = await Promise.allSettled([
    radFetch('/health', {}, 3000),
    radFetch('/v1/models', {}, 3000),
    radFetch('/server_info', {}, 3000),
    radFetch('/stats', {}, 3000),
  ])
  const online = health.status === 'fulfilled'
  const server = info.status === 'fulfilled' ? info.value?.server ?? {} : {}
  const engine = info.status === 'fulfilled' ? info.value?.engine ?? {} : {}
  const stat = stats.status === 'fulfilled' ? stats.value ?? {} : {}
  const modelList = models.status === 'fulfilled' && Array.isArray(models.value?.data) ? models.value.data : []
  // front 的 /v1/models 也会列出 cold 模型；状态栏只认驻留中的那个
  const first = modelList.find((entry) => entry?.state === 'resident' && !entry?.parent) ?? null
  const device = Array.isArray(engine.devices) ? engine.devices[0] : null
  // 速度口径：取最近一次完成请求的实测值。
  // （stat.prefill_tps / decode_tps 是引擎全程均值，空闲时归 0，不准）
  // reverse().find() = 取窗口里最新一条完成请求（窗口若留多条也稳）
  const req = Array.isArray(stat.requests)
    ? [...stat.requests].reverse().find((r) => r && r.state === 'done' && r.tps > 0)
    : null
  let prefillTps = req && req.prefill_s > 0 && req.computed > req.cached
    ? Math.max(0, req.computed - req.cached) / req.prefill_s
    : null
  let decodeTps = req?.tps ?? null
  // 注意：读 \\wsl.localhost\... 的 UNC 路径会把已关闭的 WSL 唤醒；WSL 没运行时不碰 UNC。
  const mem = wslUp ? readWslMem() : null
  // 缓存最近一次成功上报的显卡信息（加载失败时引擎没了，诊断卡还得知道显存多大）
  const st = readState()
  let stDirty = false
  if (device && (st.lastDeviceInfo?.name !== device.name || st.lastDeviceInfo?.vramBytes !== device.vram_bytes)) {
    st.lastDeviceInfo = { name: device.name, vramBytes: device.vram_bytes }
    stDirty = true
  }
  // 残留显示：引擎 /stats 的请求窗口空闲久了会清空，记住最后抓到的速度，空了回退用它
  const stLast = st.lastSpeeds ?? null
  if (prefillTps !== null || decodeTps !== null) {
    st.lastSpeeds = { prefillTps, decodeTps }
    stDirty = true
  } else if (stLast) {
    prefillTps = stLast.prefillTps
    decodeTps = stLast.decodeTps
  }
  // KV 残留：空闲时引擎释放 KV（used 归 0），记住最后一次非零占用，空了回退用它
  let kvTokensUsed = stat.kv_tokens_used ?? null
  let kvBytesUsedOut = stat.kv_bytes_used ?? null
  const stLastKV = st.lastKV ?? null
  if ((stat.kv_tokens_used ?? 0) > 0 || (stat.kv_bytes_used ?? 0) > 0) {
    st.lastKV = { tokensUsed: stat.kv_tokens_used, bytesUsed: stat.kv_bytes_used }
    stDirty = true
  } else if (stLastKV) {
    kvTokensUsed = stLastKV.tokensUsed
    kvBytesUsedOut = stLastKV.bytesUsed
  }
  // 权重分布账本（两份 .rad 合计：WSL 没运行时只回退上次的值，不碰 UNC，避免把 WSL 唤醒）
  let modelFootprint = null
  if (wslUp) {
    let bytes = 0
    let counted = 0
    for (const entry of MODELS) {
      if (!entry?.modelFile) continue
      // WSL_OPT 已含 \opt；modelFile 以 /opt 开头 → 先回退一层再拼，别拼出 \opt\opt
      try { bytes += statSync(join(WSL_OPT, '..', entry.modelFile.slice(1))).size; counted++ } catch { /* 单个读不到不停总账 */ }
    }
    if (counted) {
      modelFootprint = { bytes, count: counted }
      if (st.lastModelFootprint?.bytes !== modelFootprint.bytes || st.lastModelFootprint?.count !== modelFootprint.count) {
        st.lastModelFootprint = modelFootprint
        stDirty = true
      }
    }
  }
  if (!modelFootprint) modelFootprint = st.lastModelFootprint ?? null
  if (stDirty) writeState(st)
  // 进行中任务进度：信号取本轮探测结果（WSL 在跑 / 引擎 /health / 驻留模型）。
  const progress = computeTaskProgress({ wslUp, healthOnline: online, residentName: first?.id ?? null })
  return {
    progress,
    online,
    wslRunning: wslUp,
    hostRamBytes: totalmem(),
    deviceInfo: st.lastDeviceInfo ?? null,
    version: server.version ?? null,
    model: first?.id ?? null,
    modelState: first?.state ?? null,
    maxModelLen: server.max_model_len ?? null,
    maxNumSeqs: server.max_num_seqs ?? null,
    maxInFlight: server.max_in_flight ?? null,
    queueCap: server.queue_cap ?? null,
    uptimeS: stat.uptime_s ?? null,
    inFlight: stat.in_flight ?? null,
    running: stat.running ?? null,
    waiting: stat.waiting ?? null,
    kvTokensUsed,
    kvTokensTotal: stat.kv_tokens_total ?? null,
    kvBytesUsed: kvBytesUsedOut,
    kvBytesTotal: stat.kv_bytes_total ?? null,
    prefillTps,
    decodeTps,
    // 步计数器：客户端拿两次轮询的差值区分预填充/解码阶段（生成时转圈用）
    stepsPrefill: stat.steps_prefill ?? null,
    stepsDecode: stat.steps_decode ?? null,
    prefixHitRate: stat.prefix_hit_rate ?? null,
    // 单轮前缀命中率（最后一条完成请求）：冷启动（引擎刚重启）时为 0，用来点亮冷预填充提示
    lastReqCacheRatio: (() => {
      const rr = Array.isArray(stat.requests) && stat.requests.length ? stat.requests[stat.requests.length - 1] : null
      return rr && rr.computed > 0 && rr.cached != null ? rr.cached / rr.computed : null
    })(),
    deviceName: device?.name ?? null,
    vramBytes: device?.vram_bytes ?? null,
    vramFree: device?.vram_free ?? null,
    vramUsedBytes: device ? Math.max(0, (device.vram_bytes ?? 0) - (device.vram_free ?? 0)) : null,
    hostMemFreeBytes: freemem(),   // 整机口径（任务管理器的「可用」），占用 = hostRamBytes − 它
    baseUrls: { local: 'http://127.0.0.1:8000/v1', lan: lanBase() },
    baseWhich: st.baseWhich ?? 'local',
    wslMemTotalBytes: mem?.totalBytes ?? null,
    wslMemUsedBytes: mem ? Math.max(0, mem.totalBytes - mem.availBytes) : null,
    modelFootprint,
    arch: engine.arch ?? null,
    error: online ? null : String(health.reason?.message ?? health.status ?? 'offline'),
  }
}

/* ------------------------------------------------------------------ *
 * WSL 启停
 * ------------------------------------------------------------------ */

/* WSL 虚拟机是否在运行（-l --running 只列出已运行的发行版，不会把已关闭的拉起来）。 */
async function wslRunning() {
  try {
    const { stdout } = await execFileAsync('wsl.exe', ['-l', '--running', '--quiet'], {
      timeout: 3000,
      windowsHide: true,
      encoding: 'buffer',
    })
    const text = Buffer.isBuffer(stdout) ? stdout.toString('utf16le') : String(stdout ?? '')
    return text.split(/\r?\n/).some((name) => name.trim().toLowerCase() === DISTRO.toLowerCase())
  } catch {
    return false
  }
}

const RADIANCE_LOG_TAIL_BYTES = 512 * 1024
const RADIANCE_LOG_TAIL_MAX_LINES = 500

/** 读 Radiance 引擎日志尾部（只读文件末尾一段，不把整份大日志拉进来）。 */
function radianceLogTail(maxLines) {
  try {
    const file = join(WSL_OPT, 'logs', 'radiance.log')
    const size = statSync(file).size
    const start = Math.max(0, size - RADIANCE_LOG_TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    const fd = openSync(file, 'r')
    try {
      readSync(fd, buffer, 0, buffer.length, start)
    } finally {
      closeSync(fd)
    }
    let text = buffer.toString('utf8')
    // 从文件中间开始读时，第一行可能只剩半行；扔掉它。
    if (start > 0) {
      const newline = text.indexOf('\n')
      if (newline >= 0) text = text.slice(newline + 1)
    }
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
    return { exists: true, lines: lines.slice(-maxLines) }
  } catch {
    return { exists: false, lines: [] }
  }
}

/* 等 WSL 状态变成想要的样子（启停命令返回时状态可能还没落定）：最多等 timeoutMs。 */
async function waitForWsl(want, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if ((await wslRunning()) === want) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

async function wslRun(args, timeoutMs) {
  const { stdout, stderr } = await execFileAsync('wsl.exe', ['-d', DISTRO, '--', ...args], {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  })
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
}

async function startRadiance(model, opts = {}) {
  // start-radiance-bg.sh 内部 setsid + 端口判断，已在运行则直接返回。
  // skipWarmup：只拉引擎——RAD_SKIP_WARMUP=1 让 run-radiance.sh 跳过预热请求，
  // 配合 yaml 的 preload: false，模型在首个点名它的请求之前不会加载。
  const env = opts.skipWarmup
    ? ['env', 'RAD_SKIP_WARMUP=1', `RADIANCE_CONFIG=/opt/${model.configFile}`, '/opt/start-radiance-bg.sh']
    : ['env', `RADIANCE_CONFIG=/opt/${model.configFile}`, '/opt/start-radiance-bg.sh']
  return wslRun(env, 30000)
}

async function stopRadiance() {
  // 优雅停止：等 prefix-cache 存档写完，最长 180s（脚本内 WAIT）。
  return wslRun(['/opt/stop-radiance-graceful.sh'], 200000)
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('请求体不是合法 JSON')
    error.statusCode = 400
    throw error
  }
}

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function modelByKey(key) {
  return MODELS.find((model) => model.key === key) ?? null
}

async function buildSettingsPayload() {
  const state = readState()
  const wslUp = await wslRunning()
  const cache = { ...(state.yamlCache ?? {}) }
  let cacheDirty = false
  const models = MODELS.map((model) => {
    // 读 yaml 走 \\wsl.localhost UNC —— WSL 关着的时候不碰它（会把 WSL 唤醒），回退用上次缓存
    let text = null
    if (wslUp) {
      text = readModelYaml(model)
      if (text && cache[model.key] !== text) { cache[model.key] = text; cacheDirty = true }
    } else if (typeof cache[model.key] === 'string') {
      text = cache[model.key]
    }
    return {
      key: model.key,
      name: model.name,
      label: model.label,
      configFile: model.configFile,
      modelFile: model.modelFile,
      yamlPath: yamlPathFor(model),
      yamlText: text,
      current: parseTunables(text),
      provider: parseProviderModel(model),
      baseline: BASELINE[model.key],
      saved: state.models?.[model.key] ?? null,
    }
  })
  if (cacheDirty) { state.yamlCache = cache; writeState(state) }
  return { models, baseline: BASELINE, kvDtypes: KV_DTYPES, efforts: EFFORTS, lastStarted: state.lastStarted ?? null }
}

/** Append missing wiring blocks from profile-insert.yml into the profile cordis.patch.yml; returns added ids. */
function ensureProviderWiring() {
  const insertSrc = join(PLUGIN_DIR, 'installer', 'dsh', 'profile-insert.yml')
  if (!existsSync(insertSrc)) return []
  const patchPath = profilePatchPath()
  let text = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  if (text.trim() === '[]') text = ''
  const needAgent = !text.includes('agent-default-model')
  const needProv = !text.includes('llm-pi-ai-radiance')
  if (!needAgent && !needProv) return []
  const insertText = readFileSync(insertSrc, 'utf8').replace(/^#.*$/gm, '')
  const blocks = []
  let cur = null
  for (const line of insertText.split('\n')) {
    if (/^-/.test(line)) { cur = [line]; blocks.push(cur) }
    else if (cur) cur.push(line)
  }
  const added = []
  for (const block of blocks) {
    const txt = block.join('\n').trimEnd()
    if (txt.includes('agent-default-model') && needAgent) {
      text = text.trimEnd() + '\n' + txt + '\n'
      added.push('agent-default-model')
    } else if (txt.includes('llm-pi-ai-radiance') && needProv) {
      text = text.trimEnd() + '\n' + txt + '\n'
      added.push('llm-pi-ai-radiance')
    }
  }
  if (added.length) {
    mkdirSync(dirname(patchPath), { recursive: true })
    writeFileSync(patchPath, text, 'utf8')
  }
  return added
}
export const name = 'qwen4-console'
export const inject = ['webServer']

export function apply(ctx) {
  const log = (message, error) => {
    if (error === undefined) console.log(`${TAG} ${message}`)
    else console.warn(`${TAG} ${message}`, error)
  }

  /** provider wiring follows the plugin: top up missing entries at startup. */
  try {
    const inserted = ensureProviderWiring()
    if (inserted.length) log(`provider 接线已补写：${inserted.join('、')}（重启 DSH 后生效）`)
  } catch (error) {
    log('provider 接线写失败', error)
  }
  const server = ctx.get?.('webServer') ?? ctx.webServer
  if (!server || typeof server.register !== 'function') {
    log('没有 webServer 服务，调试台接口不可用')
    return
  }

  /** 与出厂 /api 桥相同的信任门槛；插件路由默认是公开的。 */
  const rejectUntrusted = (req, res) => {
    const connection = ctx.get?.('connection') ?? ctx.connection
    if (!connection) return false
    try {
      if (typeof connection.requestRejection === 'function') {
        const rejection = connection.requestRejection(req)
        if (rejection !== undefined && rejection !== null) {
          sendJson(res, Number(rejection) || 403, { error: '未通过连接信任检查' })
          return true
        }
      }
      if (typeof connection.admit === 'function') {
        const admission = connection.admit(req)
        if (admission !== null && typeof admission === 'object' && 'rejection' in admission) {
          sendJson(res, Number(admission.rejection) || 403, { error: '未通过连接信任检查' })
          return true
        }
      }
    } catch (error) {
      log('连接信任检查出错，放行本次请求', error)
    }
    return false
  }

  const route = {
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (req, res) => {
      if (rejectUntrusted(req, res)) return
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      try {
        /* ---- 状态探测 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/status` && req.method === 'GET') {
          sendJson(res, 200, await collectStatus())
          return
        }

        /* ---- 侧边栏实时速度：只读引擎 /stats，不碰 WSL/UNC，轻量 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/live` && req.method === 'GET') {
          try {
            const stat = await radFetch('/stats', {}, 2500)
            sendJson(res, 200, {
              online: true,
              inFlight: stat.in_flight ?? 0,
              running: stat.running ?? 0,
              prefillTps: typeof stat.prefill_tps === 'number' ? stat.prefill_tps : null,
              decodeTps: typeof stat.decode_tps === 'number' ? stat.decode_tps : null,
            })
          } catch {
            sendJson(res, 200, { online: false, inFlight: 0, running: 0, prefillTps: null, decodeTps: null })
          }
          return
        }

        /* ---- 设置总览 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/settings` && req.method === 'GET') {
          sendJson(res, 200, await buildSettingsPayload())
          return
        }

        /* ---- 只保存页面设置 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/save` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const model = modelByKey(body?.key)
          if (!model) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const state = readState()
          state.models = state.models ?? {}
          state.models[model.key] = { ...(state.models[model.key] ?? {}), ...validateSettings(body.settings) }
          writeState(state)
          syncProviderThinking(model, state.models[model.key])
          sendJson(res, 200, { ok: true, saved: state.models[model.key] })
          return
        }

        /* ---- 写回 yaml（可选重启） ---- */
        if (url.pathname === `${ROUTE_PREFIX}/apply` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const model = modelByKey(body?.key)
          if (!model) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const text = readModelYaml(model)
          if (text === null) throw Object.assign(new Error(`读不到配置文件：${yamlPathFor(model)}`), { statusCode: 500 })
          const settings = validateSettings(body.settings)
          let next = text
          if (settings.context !== undefined) next = setYamlValue(next, 'max-model-len', settings.context)
          if (settings.kvResident !== undefined) next = setYamlValue(next, 'kv-resident', settings.kvResident)
          if (settings.concurrency !== undefined) next = setYamlValue(next, 'max-num-seqs', settings.concurrency)
          if (settings.speculative !== undefined) next = setYamlValue(next, 'num-speculative-tokens', settings.speculative)
          if (settings.hostPoolMib !== undefined) next = setYamlValue(next, 'host-pool-mib', settings.hostPoolMib)
          if (settings.prefixCacheMib !== undefined) next = setYamlValue(next, 'prefix-cache-mib', settings.prefixCacheMib)

          if (settings.kvDtype !== undefined) next = setYamlValue(next, 'kv-cache-dtype', settings.kvDtype)
          if (settings.visionTower !== undefined) next = setYamlValue(next, 'vision-tower-placement', settings.visionTower)
          if (settings.temperature !== undefined) next = setYamlValue(next, 'temp', settings.temperature)
          if (settings.topP !== undefined) next = setYamlValue(next, 'top-p', settings.topP)
          if (settings.topK !== undefined) next = setYamlValue(next, 'top-k', settings.topK)
          if (settings.minP !== undefined) next = setYamlValue(next, 'min-p', settings.minP)
          if (settings.repetitionPenalty !== undefined) next = setYamlValue(next, 'repetition-penalty', settings.repetitionPenalty)
          if (next === text && body.restart !== true) {
            sendJson(res, 200, { ok: true, changed: false, restarted: false, note: 'yaml 无变化' })
            return
          }
          if (next !== text) writeFileSync(yamlPathFor(model), next, 'utf8')
          // 同步 DSH 界面的上下文长度与输出上限（provider 配置）。
          syncProviderModel(model, { contextWindow: settings.context, maxTokens: settings.maxTokens })

          const state = readState()
          state.models = state.models ?? {}
          state.models[model.key] = { ...(state.models[model.key] ?? {}), ...settings }
          writeState(state)
          syncProviderThinking(model, state.models[model.key])

          let restarted = false
          let note = next === text ? 'yaml 无变化' : '已写入配置'
          if (body.restart === true) {
            const resident = await residentModelName()
            if (resident === model.name) {
              setTask('load', model.key)
              await stopRadiance()
              await startRadiance(model)
              restarted = true
              note = '已写入并重启'
            } else if (resident === null) {
              note = '已写入；Radiance 未运行，下次启动生效'
            } else {
              note = `已写入；当前驻留的是 ${resident}，重启或切换后生效`
            }
          } else if (next !== text) {
            const resident = await residentModelName()
            if (resident === model.name) note = '已写入；驻留中的模型需重启生效'
          }
          sendJson(res, 200, { ok: true, changed: next !== text, restarted, note })
          return
        }

        /* ---- 还原到基线 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/restore` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const keys = body?.all === true ? MODELS.map((model) => model.key) : [body?.key].filter((key) => modelByKey(key))
          if (keys.length === 0) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const state = readState()
          state.models = state.models ?? {}
          for (const key of keys) {
            state.models[key] = { ...BASELINE[key] }
            syncProviderModel(modelByKey(key), { contextWindow: BASELINE[key].context, maxTokens: BASELINE[key].maxTokens })
            syncProviderThinking(modelByKey(key), BASELINE[key])
          }
          writeState(state)
          sendJson(res, 200, { ok: true, restored: keys })
          return
        }

        /* ---- 启动 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/start` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const explicit = body?.key != null
          const model = modelByKey(body?.key) ?? MODELS.find((entry) => entry.key === readState().lastStarted) ?? MODELS[0]
          const resident = await residentModelName()
          if (resident !== null && (!explicit || resident === model.name)) {
            sendJson(res, 200, { ok: true, already: true, model: resident })
            return
          }
          if (resident !== null && explicit && resident !== model.name) {
            // 单实例切换：停旧模型（等存档 + 端口关死）再启新模型。
            setTask('switch', model.key)
            await stopRadiance()
            const deadline = Date.now() + 20000
            for (;;) {
              try {
                await radFetch('/health', {}, 2000)
              } catch {
                break
              }
              if (Date.now() >= deadline) break
              await new Promise((resolve) => setTimeout(resolve, 1000))
            }
            const output = (await startRadiance(model)).stdout || ''
            const state = readState()
            state.lastStarted = model.key
            writeState(state)
            sendJson(res, 200, { ok: true, already: false, switched: true, key: model.key, output })
            return
          }
          if (await engineOnline()) {
            // 引擎在线、没有模型驻留。
            if (!explicit) {
              // 「启动 Radiance」= 只拉引擎：已经在线，no-op。
              sendJson(res, 200, { ok: true, already: true, model: null })
              return
            }
            // 「加载此模型」：引擎配置认识它 → 原地唤醒；不认识 → 用它自己的配置重启。
            const known = await knownModelNames()
            let output = ''
            setTask('load', model.key)
            if (known.includes(model.name)) {
              await wakeModel(model)
            } else {
              await stopRadiance()
              output = (await startRadiance(model)).stdout || ''
            }
            const state = readState()
            state.lastStarted = model.key
            writeState(state)
            sendJson(res, 200, { ok: true, already: false, key: model.key, output })
            return
          }
          // 引擎没在跑：不带 key = 只拉引擎（跳过预热）；带 key = 加载该模型（预热触发加载）。
          setTask(explicit ? 'load' : 'engine-start', explicit ? model.key : null)
          const output = await startRadiance(model, { skipWarmup: !explicit })
          const state = readState()
          state.lastStarted = model.key
          writeState(state)
          sendJson(res, 200, { ok: true, already: false, key: model.key, output: output.stdout || output.stderr })
          return
        }

        /* ---- 停止 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/stop` && req.method === 'POST') {
          const body = await readJsonBody(req)
          // 带 key = 从模型卡发起的卸载（进度条显示在模型卡）；不带 = 服务卡「停止 Radiance」。
          setTask('unload', body?.key != null ? modelByKey(body.key)?.key ?? null : null)
          const output = await stopRadiance()
          clearTask('route')
          sendJson(res, 200, { ok: true, output: output.stdout || output.stderr })
          return
        }

        /* ---- 切换模型（单实例：停旧启新） ---- */
        if (url.pathname === `${ROUTE_PREFIX}/switch` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const model = modelByKey(body?.key)
          if (!model) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const resident = await residentModelName()
          setTask('switch', model.key)
          let stopped = false
          if (resident !== null && resident !== model.name) {
            await stopRadiance()
            stopped = true
            // 完全卸载确认：等端口彻底关闭（最多 20s）再启动新模型，
            // 避免旧引擎还没退干净就拉起新的导致「已在运行」假象。
            const deadline = Date.now() + 20000
            for (;;) {
              try {
                await radFetch('/health', {}, 2000)
              } catch {
                break
              }
              if (Date.now() >= deadline) break
              await new Promise((resolve) => setTimeout(resolve, 1000))
            }
          }
          if (resident !== model.name) await startRadiance(model)
          const state = readState()
          state.lastStarted = model.key
          writeState(state)
          sendJson(res, 200, { ok: true, stopped, switched: resident !== model.name, from: resident, to: model.name })
          return
        }

        /* ---- 并发热调 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/hot-concurrency` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const model = modelByKey(body?.key)
          if (!model) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const value = Number.parseInt(body?.value, 10)
          if (!Number.isFinite(value) || value < CONCURRENCY_MIN || value > CONCURRENCY_MAX) {
            throw Object.assign(new Error(`并发需在 ${CONCURRENCY_MIN}–${CONCURRENCY_MAX} 之间`), { statusCode: 400 })
          }
          try {
            await radPost(`/admin/models/${encodeURIComponent(model.name)}/max-in-flight`, { max_in_flight: value }, 8000)
          } catch {
            await radPost('/admin/max-in-flight', { max_in_flight: value }, 8000)
          }
          sendJson(res, 200, { ok: true, value })
          return
        }

        /* ---- WSL 层启停：启动 = 只拉虚拟机（不启动 Radiance、不加载模型）；关闭 = shutdown 虚拟机（引擎跟着死） ---- */
        if (url.pathname === `${ROUTE_PREFIX}/wsl-start` && req.method === 'POST') {
          // 只拉 WSL 虚拟机，不启动 Radiance、不加载模型。
          // 光跑一条 true 的话，wsl.exe 一退出发行版约 10~20 秒后就会空闲停机，所以同时挂一个
          // 脱离会话的保活进程（sleep）；wsl --shutdown 时它自然一起结束。用锚定匹配避免重复挂。
          debugLog('wsl-start: begin')
          setTask('wsl-start')
          try {
            await wslRun(['bash', '-c', "pgrep -f '^sleep 2147483000$' >/dev/null 2>&1 || (setsid nohup sleep 2147483000 >/dev/null 2>&1 &); sleep 1"], 60000)
            const reached = await waitForWsl(true, 15000)
            const running = await wslRunning()
            debugLog(`wsl-start: done reached=${reached} running=${running}`)
            clearTask('route')
            sendJson(res, 200, { ok: true, running })
          } catch (error) {
            debugLog(`wsl-start: error ${error?.message ?? error}`)
            clearTask('error')
            throw error
          }
          return
        }
        if (url.pathname === `${ROUTE_PREFIX}/wsl-stop` && req.method === 'POST') {
          debugLog('wsl-stop: begin')
          setTask('wsl-stop')
          try {
            await execFileAsync('wsl.exe', ['--shutdown'], { timeout: 30000 })
            const reached = await waitForWsl(false, 15000)
            const running = await wslRunning()
            debugLog(`wsl-stop: done reached=${reached} running=${running}`)
            clearTask('route')
            sendJson(res, 200, { ok: true, running })
          } catch (error) {
            debugLog(`wsl-stop: error ${error?.message ?? error}`)
            clearTask('error')
            throw error
          }
          return
        }

        /* ---- Base URL 互斥切换（local / lan），同步写 DSH provider ---- */
        if (url.pathname === `${ROUTE_PREFIX}/set-base` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const which = body?.which === 'lan' ? 'lan' : 'local'
          const st = readState()
          st.baseWhich = which
          writeState(st)
          const target = which === 'lan' ? (lanBase() ?? 'http://127.0.0.1:8000/v1') : 'http://127.0.0.1:8000/v1'
          try {
            const pp = profilePatchPath()
            const text = readFileSync(pp, 'utf8')
            writeFileSync(pp, text.replace(/(baseURL:\s*)\S+/, `$1${target}`))
          } catch { /* profile 没就绪就算了 */ }
          sendJson(res, 200, { ok: true, which, baseURL: target })
          return
        }

        /* ---- 插件内置安装器：缺失检测 / 状态 / 一键启动 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/install/status` && req.method === 'GET') {
          sendJson(res, 200, installStatusPayload())
          return
        }
        if (url.pathname === `${ROUTE_PREFIX}/install/check` && req.method === 'GET') {
          sendJson(res, 200, await detectInstall())
          return
        }
        if (url.pathname === `${ROUTE_PREFIX}/install/start` && req.method === 'POST') {
          await readJsonBody(req)
          sendJson(res, 200, await startInstall())
          return
        }

        /* ---- 引擎日志尾部（加载失败诊断 / 服务日志选择共用）；?lines=200 可调行数 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/logtail` && req.method === 'GET') {
          const askedLines = Number.parseInt(url.searchParams.get('lines') ?? '', 10)
          const maxLines = Number.isFinite(askedLines)
            ? Math.max(1, Math.min(RADIANCE_LOG_TAIL_MAX_LINES, askedLines))
            : 25
          // UNC 读日志会唤醒已关闭的 WSL：WSL 没在运行就不读
          const tail = (await wslRunning()) ? radianceLogTail(maxLines) : { exists: false, lines: [] }
          sendJson(res, 200, tail)
          return
        }

        /* ---- 思考测试请求 ---- */
        if (url.pathname === `${ROUTE_PREFIX}/test` && req.method === 'POST') {
          const body = await readJsonBody(req)
          const model = modelByKey(body?.key)
          if (!model) throw Object.assign(new Error('未知的模型 key'), { statusCode: 400 })
          const thinking = body?.thinking !== false
          const effort = EFFORTS.includes(body?.effort) ? body.effort : null
          const prompt = typeof body?.prompt === 'string' && body.prompt.trim() !== '' ? body.prompt : '用一两句话解释什么是前缀缓存（prefix cache）。'
          const maxTokens = Number.isFinite(Number.parseInt(body?.maxTokens, 10)) ? Number.parseInt(body.maxTokens, 10) : 640
          const request = {
            model: model.name,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: maxTokens,
            stream: false,
            chat_template_kwargs: { enable_thinking: thinking },
          }
          if (thinking && effort) request.reasoning_effort = effort
          const temperature = Number(body?.temperature)
          if (Number.isFinite(temperature)) request.temperature = temperature
          const topP = Number(body?.topP)
          if (Number.isFinite(topP)) request.top_p = topP
          const topK = Number.parseInt(body?.topK, 10)
          if (Number.isFinite(topK)) request.top_k = topK
          const minP = Number(body?.minP)
          if (Number.isFinite(minP)) request.min_p = minP
          const repetitionPenalty = Number(body?.repetitionPenalty)
          if (Number.isFinite(repetitionPenalty)) request.repetition_penalty = repetitionPenalty

          const t0 = Date.now()
          const data = await radPost('/v1/chat/completions', request, 240000)
          const ms = Date.now() - t0
          const message = data?.choices?.[0]?.message ?? {}
          sendJson(res, 200, {
            ok: true,
            ms,
            reasoning: message.reasoning ?? message.reasoning_content ?? '',
            content: typeof message.content === 'string' ? message.content : '',
            usage: data?.usage ?? null,
          })
          return
        }

        sendJson(res, 404, { error: '未知接口' })
      } catch (error) {
        const status = Number(error?.statusCode) || 500
        log(`请求失败：${req?.url ?? ''}`, error)
        debugLog(`route error ${req?.url ?? ''} ${error instanceof Error ? error.message : String(error)}`)
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => server.register(route), 'qwen4-console: routes')
  } else {
    server.register(route)
  }

  log(`调试台接口就绪：${ROUTE_PREFIX}/*`)
}
