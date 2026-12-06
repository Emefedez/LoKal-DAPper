#!/usr/bin/env bash
set -euo pipefail

source scripts/echo-pod-source.sh
output="$PWD/build/echo-editor"
"$echo_pod_python" -m pip install -r "$echo_pod_source/tools/requirements.txt"
cmake --preset web -S "$echo_pod_source" -B "$output/preview-build" -G Ninja
cmake --build "$output/preview-build" --target echo_preview
"$echo_pod_python" "$echo_pod_source/tools/web_editor.py" \
  --pages "$echo_pod_source/web/editor" \
  --module "$output/preview-build/platform/web/echo_preview.wasm" \
  --themes "$echo_pod_source/assets/themes" --community "$echo_pod_source/themes" \
  --definitions "$echo_pod_source/src/ui/include/ui" \
  --glyphs "$echo_pod_source/assets/fonts/glyph_pack.json" --packs "$echo_pod_source/src/fonts/packs" \
  --output "$output/site"
node "$echo_pod_source/web/editor/render_theme.mjs" "$output/site"
git -C "$echo_pod_source" archive --format=zip --prefix="echopod-$echo_pod_tag/" \
  "$echo_pod_revision" > "$output/echo-editor-source.zip"
cp "$echo_pod_source/LICENSE" "$output/LICENSE"
