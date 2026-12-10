#!/usr/bin/env bash
#
# 端到端测试的编排脚本。
#
# 它负责起**测试专用的** vite 与无头 Chrome（端口与开发用的错开），
# 跑完再收拾干净。服务端与数据库**不由它管** —— 那两样是共享的，
# 脚本不该悄悄重启它们（真出问题时你应该看见，而不是被脚本掩盖）。
#
# 用法：
#   bash tests/e2e/run.sh                 # 跑全部
#   bash tests/e2e/run.sh preview         # 只跑某一个
#
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

# ⚠️ 端口必须与「桶的 CORS 规则里放行的 origin」一致（见 README）。
WEB_PORT="${HG_WEB_PORT:-8862}"
CDP_PORT="${HG_CDP_PORT:-9227}"
API_PORT="${HG_API_PORT:-3200}"
HLS_FIXTURE="${HG_HLS_FIXTURE:-/tmp/hg_hls_fixture}"

export HG_WEB_BASE="http://localhost:${WEB_PORT}"
export HG_CDP_BASE="http://127.0.0.1:${CDP_PORT}"
export HG_API_BASE="http://127.0.0.1:${API_PORT}"
export HG_HLS_FIXTURE="${HLS_FIXTURE}"
# 所有套件都会直连数据库写测试夹具；必须显式声明这是测试环境
export HG_ALLOW_TEST_DATA=1

VITE_PID=""
CHROME_PID=""

cleanup() {
  [ -n "$VITE_PID" ] && kill "$VITE_PID" 2>/dev/null
  [ -n "$CHROME_PID" ] && kill "$CHROME_PID" 2>/dev/null
}
trap cleanup EXIT

# ── 前置检查 ──
if ! curl -sf -o /dev/null -X POST "$HG_API_BASE/api/admin/auth/login" \
     -H 'Content-Type: application/json' \
     -d '{"username":"x","password":"x"}'; then
  echo "⚠️  服务端 $HG_API_BASE 没响应。先起它：cd hg_server && npm run start:dev" >&2
  exit 2
fi

# 真实 HLS 素材（预览测试要用；没有就现生成）
if [ ! -f "$HLS_FIXTURE/index.m3u8" ]; then
  echo "── 生成 HLS 夹具（ffmpeg）──"
  bash "$HERE/fixtures/make-hls.sh" "$HLS_FIXTURE" >/dev/null
fi

echo "── 起 vite（:${WEB_PORT}）与无头 Chrome（CDP :${CDP_PORT}）──"
( cd "$ROOT" && npx vite --port "$WEB_PORT" --strictPort >/tmp/hg_e2e_vite.log 2>&1 ) &
VITE_PID=$!

CHROME_BIN="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
if [ ! -x "$CHROME_BIN" ]; then
  echo "找不到 Chrome：${CHROME_BIN}（用 CHROME_BIN 环境变量指定）" >&2
  exit 2
fi
"$CHROME_BIN" --headless=new --remote-debugging-port="$CDP_PORT" \
  --user-data-dir="$(mktemp -d)" --no-first-run --no-default-browser-check \
  --disable-gpu --autoplay-policy=no-user-gesture-required about:blank \
  >/tmp/hg_e2e_chrome.log 2>&1 &
CHROME_PID=$!

# 等就绪
for _ in $(seq 1 30); do
  curl -sf -o /dev/null "$HG_WEB_BASE/" && curl -sf -o /dev/null "$HG_CDP_BASE/json/version" && break
  sleep 1
done
curl -sf -o /dev/null "$HG_WEB_BASE/" || { echo "vite 没起来，见 /tmp/hg_e2e_vite.log" >&2; exit 2; }
curl -sf -o /dev/null "$HG_CDP_BASE/json/version" || { echo "Chrome 没起来，见 /tmp/hg_e2e_chrome.log" >&2; exit 2; }
echo ""

# ── 跑测试 ──
if [ $# -gt 0 ]; then
  SUITES=("$@")
else
  SUITES=(audit preview password users-reset trade-plans)
fi

FAILED=0
for name in "${SUITES[@]}"; do
  echo "════════════════════════════════════════"
  echo "  $name"
  echo "════════════════════════════════════════"
  if ! node "$HERE/$name.mjs"; then FAILED=1; fi
  echo ""
done

# ⚠️ 有失败就**以非 0 退出** —— 否则 CI 里永远是绿的
exit $FAILED
