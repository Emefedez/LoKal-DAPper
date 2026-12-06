#!/usr/bin/env bash
set -euo pipefail

tag=v0.15.0
revision=bb2df082941abc6e884de97a56eaa283d9809f4f
source_dir="${ECHO_SYNC_SOURCE:-build/echo-sync-source}"
python_bin="${ECHO_SYNC_PYTHON:-python}"
output=build/echo-sync
work=build/echo-sync-pyinstaller

if [[ ! -d "$source_dir/.git" ]]; then
  git clone --depth 1 --branch "$tag" https://github.com/BasilSkyWalk/echopod.git "$source_dir"
fi
if [[ "$(git -C "$source_dir" rev-parse HEAD)" != "$revision" ]] ||
   [[ -n "$(git -C "$source_dir" status --porcelain --untracked-files=no)" ]]; then
  echo "echo-sync requires a clean EchoPod $tag checkout at $revision." >&2
  exit 1
fi

"$python_bin" -m pip install -r "$source_dir/tools/requirements.txt" -r "$source_dir/tools/requirements-build.txt"
mkdir -p "$output" "$work"
"$python_bin" -m PyInstaller --clean --noconfirm --onefile --console --name echo-sync \
  --paths "$source_dir/tools" --distpath "$output" --workpath "$work" --specpath "$work" \
  "$source_dir/tools/echo_sync.py"

git -C "$source_dir" archive --format=zip --prefix="echopod-$tag/" "$revision" LICENSE CREDITS.md README.md tools > "$output/echo-sync-source.zip"
cp "$source_dir/LICENSE" "$output/LICENSE"
if [[ -f "$output/echo-sync.exe" ]]; then
  "$output/echo-sync.exe" --help
else
  "$output/echo-sync" --help
fi
