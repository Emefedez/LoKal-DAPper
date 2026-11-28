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

## License
[MIT](https://opensource.org/license/mit)
