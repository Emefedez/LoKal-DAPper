#!/usr/bin/env bash
set -euo pipefail

source scripts/echo-pod-source.sh
output=build/echo-sync
work=build/echo-sync-pyinstaller

"$echo_pod_python" -m pip install -r "$echo_pod_source/tools/requirements.txt" -r "$echo_pod_source/tools/requirements-build.txt"
mkdir -p "$output" "$work"
"$echo_pod_python" -m PyInstaller --clean --noconfirm --onefile --console --name echo-sync \
  --paths "$echo_pod_source/tools" --distpath "$output" --workpath "$work" --specpath "$work" \
  "$echo_pod_source/tools/echo_sync.py"

git -C "$echo_pod_source" archive --format=zip --prefix="echopod-$echo_pod_tag/" "$echo_pod_revision" LICENSE CREDITS.md README.md tools > "$output/echo-sync-source.zip"
cp "$echo_pod_source/LICENSE" "$output/LICENSE"
if [[ -f "$output/echo-sync.exe" ]]; then
  "$output/echo-sync.exe" --help
else
  "$output/echo-sync" --help
fi
