#!/usr/bin/env bash
#
# 生成端到端测试用的**真实** HLS 素材。
#
# ## ⚠️ 为什么必须是真的
#
# 用 `Buffer.alloc(4096, 7)` 那种假分片能验证「网络链路」（请求发出、
# CORS 放行、206 回来），但 hls.js 拿到之后会 `fragParsingError`、
# `SourceBuffer.appendBuffer` 永远是 0 —— **验不到「画面出来了没有」**。
#
# 而「画面出来了没有」才是预览播放器这个功能的意义。
# 这个项目在这上面栽过：17 条断言全绿，播放器其实一个字节都没播出来。
#
# 产物：320x240、12 秒、H.264 + AAC、切成 2 片各 6 秒。
# 判据：分片以 `0x47` 开头（MPEG-TS 同步字节）。
#
# 用法：bash tests/e2e/fixtures/make-hls.sh [输出目录]
set -euo pipefail

OUT="${1:-$(mktemp -d)/hls}"
mkdir -p "$OUT"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "需要 ffmpeg：brew install ffmpeg" >&2
  exit 1
fi

ffmpeg -y -loglevel error \
  -f lavfi -i "testsrc=duration=12:size=320x240:rate=15" \
  -f lavfi -i "sine=frequency=440:duration=12" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 15 \
  -c:a aac -shortest \
  -f hls -hls_time 6 -hls_playlist_type vod \
  -hls_segment_filename "$OUT/seg_%04d.ts" \
  "$OUT/index.m3u8"

# ⚠️ 自检：分片必须真的是 MPEG-TS。少了这一步，将来 ffmpeg 换版本或参数写错，
#    又会退化成「假分片」，而测试照样跑、照样绿 —— 正是要防的那件事。
for f in "$OUT"/seg_*.ts; do
  head=$(xxd -l 1 -p "$f")
  if [ "$head" != "47" ]; then
    echo "生成的分片不是 MPEG-TS（首字节 $head ≠ 47）：$f" >&2
    exit 1
  fi
done

echo "$OUT"
