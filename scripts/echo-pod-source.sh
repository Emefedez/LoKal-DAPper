# Shared by the native echo-sync and WebAssembly editor builds.
echo_pod_tag=v0.15.0
echo_pod_revision=bb2df082941abc6e884de97a56eaa283d9809f4f
echo_pod_source="${ECHO_SYNC_SOURCE:-build/echo-sync-source}"
echo_pod_python="${ECHO_SYNC_PYTHON:-python}"

if [[ ! -d "$echo_pod_source/.git" ]]; then
  git clone --depth 1 --branch "$echo_pod_tag" https://github.com/BasilSkyWalk/echopod.git "$echo_pod_source"
fi
if [[ "$(git -C "$echo_pod_source" rev-parse HEAD)" != "$echo_pod_revision" ]] ||
   [[ -n "$(git -C "$echo_pod_source" status --porcelain --untracked-files=no)" ]]; then
  echo "This build requires a clean EchoPod $echo_pod_tag checkout at $echo_pod_revision." >&2
  exit 1
fi
echo_pod_source="$(cd "$echo_pod_source" && (pwd -W 2>/dev/null || pwd))"
