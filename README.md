# LoKal-DAPper <img src="public/lokal-icon-rounded.png" alt="LoKal-DAPper icon" width="48" align="absmiddle">

**A lightweight DAC/DAP-focused fork of [Lokal Music](https://github.com/lokal-music/desktop).**

![LoKal-DAPper](https://img.shields.io/badge/fork-LoKal--DAPper-38bdf8?labelColor=0f1115) ![Upstream Lokal](https://img.shields.io/badge/upstream-lokal--music%2Fdesktop-1c2028) ![License](https://img.shields.io/badge/license-MIT-green)

## Credits
Built on [lokal-music/desktop](https://github.com/lokal-music/desktop) (by [sipbuu](https://github.com/sipbuu) & [CHEYCKIT](https://github.com/CHEYCKIT), MIT) with Lite UI and Spotify PKCE flow inspired by [crmne/spotifast](https://github.com/crmne/spotifast).

## Features
- **DAC / DAP Workspace**: auto-detects internal storage & SD cards (USB Mass Storage & MTP), hides system clutter (`Android`, `LOST.DIR`, `.DS_Store`, `._*`), parses hi-res/lossless tags, edits tags in place, deletes/renames/creates folders directly, deduplicates (including keeping playlist copies over author-folder duplicates), and exports relative `.m3u` / `.m3u8` playlists.
- **Smart Sort, Full Library Sync & T3Code AI Autofill**: gather loose/misplaced tracks into existing artist folders without touching the rest of your layout, sync your entire downloaded local library while skipping repeats and worse-quality copies, or ask a local **T3Code** LLM (with model chooser) to autofill folder placements.
- **Spotify OAuth PKCE, Preview & Native Lokal Downloads**: read-only loopback PKCE (`http://127.0.0.1:8989/login`) matching Liked Songs, Playlists, and Albums against your DAC & local library — preview tracks directly, download missing songs through Lokal's Search/Download pipeline (including YouTube **Songs + Videos**), sync downloaded songs in one click, or remove tracks from your DAP.

![DAC Library](docs/screenshots/dac-library.png)
![Smart Sort & Reorganize](docs/screenshots/dac-reorganize.png)
![Spotify Sync & Native Downloads](docs/screenshots/dac-spotify.png)

## Quick Start
```bash
git clone https://github.com/Emefedez/LoKal-DAPper.git
cd LoKal-DAPper
npm install
npm run gen:icons && npx vite build
LOKAL_LOAD_DIST=1 ./node_modules/.bin/electron .
```

**Spotify OAuth**: create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), add redirect URI `http://127.0.0.1:8989/login`, and paste your Client ID in **DAC / DAP → Spotify Sync**.

## EchoPod and sync

- In **DAC / DAP → EchoPod**, the app checks for the latest firmware and can download, verify and stage it on your Echo Mini. Eject both volumes to let the player apply the update. The tab also runs the bundled echo-sync to build the microSD library and covers. See the [EchoPod user guide](https://github.com/BasilSkyWalk/echopod/blob/main/docs/user-guide.md).
- **Open theme editor** and **Browse themes** open the official EchoPod web tools inside the app. The editor, live player preview and bundled gallery work offline. The **Online gallery** button loads the live community site in the same window for sharing and voting.
- Smart Add skips songs already on the selected drive by default. **Include quality upgrades** queues better copies. **Remove skipped from queue** and **Clear queue** discard queue entries. The separate cleanup options remove lower-quality copies after a successful transfer.
- Stations, Videos and Recap can be restored under **Settings → Appearance → Sidebar order**.
- Official builds include echo-sync and the EchoPod editor with their GPL-3.0 license and corresponding source in the app resources. For a local build, run `npm run build:echo-sync` and `npm run build:echo-editor` before starting or packaging the app. Both use Python 3.12 and pip. The editor also needs CMake, Ninja, Clang and LLVM's WebAssembly linker. Use `ECHO_SYNC_PYTHON` to point to a virtual environment interpreter.

## License
[MIT](https://opensource.org/license/mit)
