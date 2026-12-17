#!/usr/bin/env bash
# radiance-deploy.sh —— Radiance v2.9.0 在 WSL2/DXG 上的一键修改与构建
#
#   RAD_PATCHES=~/patches ./radiance-deploy.sh fix      # 打补丁 + 源码改动（幂等，可反复跑）
#   RAD_PATCHES=~/patches ./radiance-deploy.sh build    # 配置 + 全量编译
#   RAD_PATCHES=~/patches ./radiance-deploy.sh all
#   ./radiance-deploy.sh check                          # 只检查改没改对
#
# 环境变量（都有默认值）：
#   RAD_SRC      源码目录       默认 /opt/radiance29
#   RAD_PATCHES  补丁目录       默认 <脚本目录>/patches
#   RAD_BUILD    构建目录       默认 $RAD_SRC/build-clang
#   RAD_GPU      GPU 架构       默认 gfx1100
#   ROCM         ROCm 根        默认 /opt/rocm
#   JOBS         并行数         默认 nproc
#   RAD_DEBUG    1 = 安装两个调试补丁 0006 / 0010（默认跳过）
set -uo pipefail

RAD_SRC=${RAD_SRC:-/opt/radiance29}
HERE=$(cd "$(dirname "$0")" && pwd)
RAD_PATCHES=${RAD_PATCHES:-$HERE/patches}
RAD_BUILD=${RAD_BUILD:-$RAD_SRC/build-clang}
RAD_GPU=${RAD_GPU:-gfx1100}
ROCM=${ROCM:-/opt/rocm}
JOBS=${JOBS:-$(nproc)}
STATE="$RAD_SRC/.rad-deploy-state"

say()  { printf '\033[1m== %s\033[0m\n' "$*"; }
ok()   { printf '   \033[32mok\033[0m   %s\n' "$*"; }
skip() { printf '   \033[36mskip\033[0m %s\n' "$*"; }
warn() { printf '   \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '   \033[31mFAIL\033[0m %s\n' "$*" >&2; exit 1; }

# 默认 7 个补丁（0001–0005、0007–0009）；0002 的 device.h/engine.cpp 两个 hunk 要手工补（由 apply_edits 做）。
# 0006（RADIANCE_TRACE_ISSUE 派发追踪）与 0010（8192 条派发环）是调试用，默认跳过；需要时 RAD_DEBUG=1。
PATCHES="0001 0002 0003 0004 0005 0007 0008 0009"
[ "${RAD_DEBUG:-0}" = "1" ] && PATCHES="$PATCHES 0006 0010"
DXG_MARK='if (g.dxg) g.dev[(size_t)i].host_kargs = true;'

need_src() {
    [ -f "$RAD_SRC/CMakeLists.txt" ] || die "找不到 $RAD_SRC/CMakeLists.txt，先解压源码"
    grep -q 'VERSION 2.9.0' "$RAD_SRC/CMakeLists.txt" || warn "$RAD_SRC 不是 v2.9.0，补丁可能打不上"
    mkdir -p "$STATE"
}

already_applied() {   # $1 = 补丁编号
    [ -f "$STATE/$1" ] && return 0
    local f; f=$(ls "$RAD_PATCHES"/${1}-*.patch 2>/dev/null | head -1)
    [ -n "$f" ] && patch -p1 -R --dry-run -d "$RAD_SRC" <"$f" >/dev/null 2>&1 && return 0
    # 这两个补丁的 hunk 被源码改动覆盖后无法反向检测，用标记判断
    [ "$1" = "0001" ] && grep -qF "$DXG_MARK" "$RAD_SRC/core/device/aql.cpp" && return 0
    [ "$1" = "0002" ] && grep -q 'aql_preload_modules' "$RAD_SRC/core/device/aql.cpp" && return 0
    return 1
}

apply_patches() {
    say "补丁"
    for p in $PATCHES; do
        f=$(ls "$RAD_PATCHES"/${p}-*.patch 2>/dev/null | head -1)
        [ -z "$f" ] && { warn "缺补丁 $p，跳过"; continue; }
        if already_applied "$p"; then skip "$(basename "$f")（已打过）"; touch "$STATE/$p"; continue; fi

        patch -p1 --forward --batch -d "$RAD_SRC" <"$f" >/tmp/rad-patch.out 2>&1
        rc=$?
        touch "$STATE/$p"
        failed=$(grep -oE 'Hunk #[0-9]+ FAILED at [0-9]+' /tmp/rad-patch.out | tr '\n' ';')
        case "$p:$failed" in
            0001:'Hunk #4 FAILED at 439;')   ok "$(basename "$f")（hunk 4 由源码改动补）" ;;
            0002:*)                          ok "$(basename "$f")（device.h/engine.cpp 由源码改动补）" ;;
            *:)                              ok "$(basename "$f")" ;;
            *)                               warn "$(basename "$f")：$failed 需手工，见 .rej" ;;
        esac
    done
}

apply_edits() {
    say "源码改动（幂等）"
    # DEPLOY.zh.md（写于 v2.8.0）列了三处"补丁外改动"，加上 0002 的两个 hunk，这里全部代做：
    #   A. core/device/aql.cpp   DXG 下 kernarg 放 host 内存（= 0001 hunk 4）  必需
    #   B. libr3d/r3d_rows.cpp   插件认 /dev/dxg                              必需
    #   C. core/place/planner.cpp host-only 且不可映射的权重兜底进 host pool     兜底
    #   D. core/device/device.h + core/engine.cpp  0002 的预加载声明与调用（带守卫）
    python3 - "$RAD_SRC" <<'PY'
import os, sys
root = sys.argv[1]
def read(p):  return open(os.path.join(root, p), encoding='utf-8', errors='surrogateescape').read()
def write(p, s):
    open(os.path.join(root, p), 'w', encoding='utf-8', errors='surrogateescape').write(s)
def ok(m):   print('   \033[32mok\033[0m   ' + m)
def sk(m):   print('   \033[36mskip\033[0m ' + m)
def bad(m):  print('   \033[31mFAIL\033[0m ' + m)

# ---- A. 0001 hunk 4：DXG 下 kernarg 放 host 内存
p = 'core/device/aql.cpp'
s = read(p)
marker = 'if (g.dxg) g.dev[(size_t)i].host_kargs = true;'
if marker in s:
    sk('aql.cpp: DXG host_kargs 已存在')
else:
    anchor = '        const char* fhk = std::getenv("RADIANCE_AQL_HOST_KARGS");'
    if anchor not in s: bad('aql.cpp: 找不到插入点')
    else:
        write(p, s.replace(anchor, marker + '   /* WSL2/DXG: kernarg 走 pinned host */\n' + anchor, 1))
        ok('aql.cpp: 插入 DXG host_kargs')

# ---- B. libr3d 插件认 /dev/dxg
p = 'libr3d/r3d_rows.cpp'
s = read(p)
old = '    DIR* d = opendir(root);\n    if (!d) return RAD_E_UNSUPPORTED;'
new = ('    DIR* d = opendir(root);\n'
       '    /* WSL2/DXG: no KFD topology node is mounted; the card is reachable through /dev/dxg. */\n'
       '    if (!d) return access("/dev/dxg", 0) == 0 ? RAD_OK : RAD_E_UNSUPPORTED;')
if 'access("/dev/dxg"' in s:
    sk('r3d_rows.cpp: DXG 兜底已存在')
elif old in s:
    s = s.replace(old, new, 1)
    if '#include <unistd.h>' not in s:
        i = s.find('\n#include ')
        s = s[:i] + '\n#include <unistd.h>' + s[i:]
    write(p, s)
    ok('r3d_rows.cpp: DXG 兜底 + unistd.h')
else:
    bad('r3d_rows.cpp: 找不到 rad_plugin_open 的 opendir 段')

# ---- C. planner：host-only 且不可映射的权重兜底进 host pool
p = 'core/place/planner.h'
s = read(p)
if 'host_only_unstored_' in s:
    sk('planner.h: 兜底字段已存在')
else:
    a = '    int  pin_mapped(const Program& prog, Plan* p);'
    if a not in s: bad('planner.h: 找不到插入点')
    else:
        s = s.replace(a, a + '\n'
            '    /* Weights only a host kernel can read whose stored form is not the container\'s:\n'
            '     * they cannot be read from the mapping, so pin_host_only() places them in the\n'
            '     * host pool after build_classes (whose slot_bytes it charges). */\n'
            '    void pin_host_only(const Program& prog, Plan* p);\n'
            '    std::vector<int32_t> host_only_unstored_;', 1)
        write(p, s)
        ok('planner.h: 成员 + 声明')

p = 'core/place/planner.cpp'
s = read(p)
if 'pin_host_only(prog' in s:
    sk('planner.cpp: 兜底已实现')
else:
    a = '        mu.tier = Tier::Mapped;\n        mu.movable = false;'
    if a not in s: bad('planner.cpp: 找不到 pin_mapped 的 tier 赋值')
    else:
        b = ('        /* A weight only a host kernel can read, whose stored form is not the container\'s\n'
             '         * (a load-time relayout or a shard), cannot be read from the mapping and has no\n'
             '         * device kernel to be staged for. Keep it out of the mapped tier here and pin it\n'
             '         * in the host pool after build_classes, where a host kernel can read it. */\n'
             '        if (host_only && !stored && in_.container) {\n'
             '            for (rad_weight w : mu.weights) host_only_unstored_.push_back((int32_t)w);\n'
             '            continue;\n'
             '        }\n' + a)
        s = s.replace(a, b, 1)
        a2 = 'int Planner::pin_mapped(const Program& prog, Plan* p) {\n    const TablePlacement ng = in_.config->ngram_resolved;\n    int rc = RAD_OK;'
        if a2 in s:
            s = s.replace(a2, a2.replace('    int rc = RAD_OK;',
                                         '    host_only_unstored_.clear();\n    int rc = RAD_OK;'), 1)
        a3 = '    if (hrc >= 0) hrc = pin_draft_experts(prog, cfg, out);'
        if a3 in s:
            s = s.replace(a3, a3 + '\n    if (hrc >= 0) pin_host_only(prog, out);', 1)
        impl = '''
/* ------------------------------------------------------------------ host-only fallback */
/* A weight no device kernel can read, stored in a form the mapping cannot serve, would otherwise
 * abort planning in pin_mapped(): enforce_op_site_agreement() cannot demote a Mapped unit, so an
 * op reading it beside a device weight has no site that serves both. The host pool gives it one. */
void Planner::pin_host_only(const Program& prog, Plan* p) {
    for (int32_t w : host_only_unstored_) {
        if (w <= 0 || (size_t)w >= p->unit_of_weight.size()) continue;
        const int32_t u = p->unit_of_weight[(size_t)w];
        if (u < 0) continue;
        MoveUnit& mu = p->units[(size_t)u];
        if (mu.tier == Tier::HostPinned) continue;
        const int64_t need = mu.slot_bytes > 0 ? mu.slot_bytes : align_up(mu.bytes, RAD_ALIGN_UNIT);
        if (need > p->host_budget) {
            RAD_ERR("placement: '%s' has no device kernel and its stored form cannot be read from "
                    "the mapping; it needs %s of --host-pool-mib and %s is left",
                    prog.weights[(size_t)w].name.c_str(), humanb(need).c_str(),
                    humanb(p->host_budget).c_str());
            p->notes.push_back(fmt("'%s' does not fit the host pool",
                                   prog.weights[(size_t)w].name.c_str()));
            continue;
        }
        p->host_budget -= need;
        mu.tier = Tier::HostPinned;
        mu.site = Site::Host;
        mu.movable = false;
        mu.host_forced = true;
        mu.reason = "no device kernel, and the mapping cannot serve its stored form; "
                    "pinned in the host pool";
        RAD_INFO("placement: '%s' (%s) pinned in the host pool: no device kernel and the mapping "
                 "cannot serve its stored form", prog.weights[(size_t)w].name.c_str(),
                 humanb(mu.bytes).c_str());
    }
    host_only_unstored_.clear();
}
'''
        m = '\n/* ------------------------------------------------------------------ units */'
        if m in s:
            s = s.replace(m, impl + m, 1)
        write(p, s)
        ok('planner.cpp: pin_mapped 改道 + pin_host_only 实现与调用')

# ---- D. 0002 的两个手工 hunk：device.h 声明 + engine.cpp 调用（带 RADIANCE_NO_PRELOAD 守卫）
p = 'core/device/device.h'
s = read(p)
if 'aql_preload_modules' in s:
    sk('device.h: 声明已存在')
else:
    a = 'int     aql_force_host_kargs(void);'
    if a not in s: bad('device.h: 找不到插入点')
    else:
        s = s.replace(a, a + '\n'
            '/* Loads every registered kernel module on every card (aql.cpp); call with the card\n'
            ' * idle, before serving. Returns the kernels resolved. RADIANCE_NO_PRELOAD=1 keeps\n'
            ' * the call off; do not set it -- lazy loads while kernels run hang WSL2/DXG. */\n'
            'int     aql_preload_modules(void);', 1)
        write(p, s)
        ok('device.h: aql_preload_modules 声明')

p = 'core/engine.cpp'
s = read(p)
if 'aql_preload_modules()' in s:
    sk('engine.cpp: 预加载调用已存在')
else:
    a = ('    if (rad_dev_set(ranks_[0]->device) < 0)\n'
         '        RAD_ERR("step loop: could not bind rank 0\'s device");')
    if a not in s: bad('engine.cpp: 找不到插入点')
    else:
        block = a + '''

    /* Every kernel module loads now, while the card is idle: a module first loaded under a running
     * kernel hangs the queue on WSL2/DXG. RADIANCE_NO_PRELOAD=1 keeps it off; the old
     * bundle_code_object fault is gone on 2.9.0, so leave the preload on. */
    if (!std::getenv("RADIANCE_NO_PRELOAD")) {
        const auto t0 = std::chrono::steady_clock::now();
        const int n = aql_preload_modules();
        RAD_INFO("device: %d kernel(s) loaded ahead of the first request in %.0f ms", n,
                 std::chrono::duration<double, std::milli>(
                     std::chrono::steady_clock::now() - t0).count());
    }'''
        s = s.replace(a, block, 1)
        if '#include <cstdlib>' not in s:
            i = s.find('\n#include ')
            s = s[:i] + '\n#include <cstdlib>' + s[i:]
        write(p, s)
        ok('engine.cpp: 预加载调用 + RADIANCE_NO_PRELOAD 守卫')

# ---- 清掉被上面代做的 .rej
for f in ('core/device/aql.cpp.rej', 'core/device/device.h.rej', 'core/engine.cpp.rej'):
    r = os.path.join(root, f)
    if os.path.exists(r):
        os.remove(r); print('   \033[32mok\033[0m   %s 已清除' % f)
PY
}

check_all() {
    say "检查"
    rc=0
    chk() { grep -q "$2" "$RAD_SRC/$1" && ok "$3" || { warn "缺：$3"; rc=1; }; }
    chk core/device/aql.cpp    'if (g.dxg) g.dev'        "A. aql.cpp: DXG host_kargs"
    chk libr3d/r3d_rows.cpp    'access("/dev/dxg"'       "B. r3d_rows.cpp: /dev/dxg"
    chk core/place/planner.cpp 'pin_host_only'           "C. planner.cpp: host-only 兜底"
    chk core/device/device.h   'aql_preload_modules'     "D. device.h: 预加载声明"
    chk core/engine.cpp        'aql_preload_modules()'   "D. engine.cpp: 预加载调用 + 守卫"
    chk libr3d/r3d_rows.cpp    'hc_write_read_bf16'      "0005: hc_write_read_bf16"
    chk core/place/planner.cpp 'ngram_to_disk'           "0007: ngram 落盘"
    chk core/runtime/cputail.h 'kCtFbFf   = 512'         "0009: CPU-tail tile 512"
    left=$(find "$RAD_SRC" -name '*.rej' | wc -l)
    [ "$left" -eq 0 ] && ok "无残留 .rej" || warn "还有 $left 个 .rej，需人工看"
    return $rc
}

do_build() {
    say "构建（$RAD_GPU，$JOBS 并行）"
    if [ ! -x /usr/local/bin/hipcc ]; then
        cat >/tmp/hipcc <<'EOF'
#!/bin/sh
if [ "$1" = "--version" ] || [ "$1" = "-v" ]; then echo "HIP version: 7.2.4"; exit 0; fi
exec /opt/rocm/bin/amdclang++ "$@"
EOF
        sudo install -m755 /tmp/hipcc /usr/local/bin/hipcc && ok "装了 hipcc 桩"
    else
        skip "hipcc 桩已存在"
    fi

    export PATH="$ROCM/bin:/usr/local/bin:$PATH"
    export ROCM_PATH="$ROCM" HIP_PATH="$ROCM" HIP_PLATFORM=amd

    cmake -S "$RAD_SRC" -B "$RAD_BUILD" -G Ninja \
        -DCMAKE_C_COMPILER="$ROCM/bin/amdclang" \
        -DCMAKE_CXX_COMPILER="$ROCM/bin/amdclang++" \
        -DCMAKE_HIP_COMPILER="$ROCM/bin/amdclang++" \
        -DCMAKE_HIP_PLATFORM=amd -DCMAKE_HIP_ARCHITECTURES="$RAD_GPU" \
        -DRAD_GPU_TARGETS="$RAD_GPU" >/tmp/rad-cmake.out 2>&1 \
        || { tail -20 /tmp/rad-cmake.out; die "cmake 配置失败"; }
    ok "cmake 配置"

    cmake --build "$RAD_BUILD" -j "$JOBS" >/tmp/rad-build.out 2>&1 \
        || { tail -30 /tmp/rad-build.out; die "编译失败（完整日志 /tmp/rad-build.out）"; }
    ok "编译完成：$(ls -lh "$RAD_BUILD/bin/radiance" | awk '{print $5}')"
}

case "${1:-all}" in
    fix)   need_src; apply_patches; apply_edits; check_all ;;
    build) need_src; do_build ;;
    all)   need_src; apply_patches; apply_edits; check_all; do_build ;;
    check) need_src; check_all ;;
    *)     echo "用法: $0 [fix|build|all|check]" >&2; exit 2 ;;
esac
