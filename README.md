# LoKal-DAPper <img src="public/lokal-icon-rounded.png" alt="LoKal-DAPper icon" width="64" align="absmiddle">

**A lightweight, DAC/DAP-focused fork of [Lokal Music](https://github.com/lokal-music/desktop).**  
LoKal-DAPper opens straight into a sharp, low-overhead portable player workspace where you can browse and manage your DAC/DAP's folder hierarchy, artwork, and lossless audio tags, cross-match your Spotify Liked Songs and playlists via official OAuth 2.0 + PKCE, and sync owned local files or purchased lossless ZIP archives straight onto your device.

![LoKal-DAPper](https://img.shields.io/badge/fork-LoKal--DAPper-38bdf8?labelColor=0f1115) ![Upstream Lokal](https://img.shields.io/badge/upstream-lokal--music%2Fdesktop-1c2028) ![Electron](https://img.shields.io/badge/Electron-44-47848F) ![React](https://img.shields.io/badge/React-19-61DAFB) ![License](https://img.shields.io/badge/license-MIT-green)

---

## Thank You & Credits

A huge thank you to **[sipbuu](https://github.com/sipbuu)**, **[CHEYCKIT](https://github.com/CHEYCKIT)**, and everyone behind **[lokal-music/desktop](https://github.com/lokal-music/desktop)** for building and open-sourcing Lokal under the MIT license. LoKal-DAPper builds directly on top of their local-first music player, SQLite library engine, and audio stack — all original Lokal capabilities remain available whenever you want them.

Additional thanks to **[crmne/spotifast](https://github.com/crmne/spotifast)** for inspiring the lightweight, flat, zero-bloat UI approach and the clean loopback Spotify Web API OAuth 2.0 + PKCE flow (`http://127.0.0.1:8989/login`).

---

## Key Features

### 1. Adaptive Two-Pane DAC / DAP Library Explorer (Default View)
- **Drive auto-detection**: spots mounted portable players and SD cards (`/run/media`, `/media`, `/mnt`, `/Volumes`, Windows drives) with live free-space gauges, or lets you open any local folder.
- **Persistent folder tree + grouped main view**: browse your DAC's directory hierarchy alongside collapsible folder groups, album/folder cards, embedded + folder cover artwork thumbnails, and direct playback through Lokal.
- **Hi-res & lossless metadata**: parses `FLAC`, `WAV`, `AIFF`, `ALAC`, `APE`, `WV`, `DSF`/`DFF`, `MP3`, `M4A`, `AAC`, `OGG`, `OPUS`, and `WMA` (`music-metadata`) with **Hi-Res**, **Lossless**, **High**, and **Low** audio spec badges.
- **Direct file & tag tools**: edit embedded audio tags in place (`node-taglib-sharp`), create/rename/move/delete folders and tracks (strictly confined inside the DAC root), prune empty folders, deduplicate by audio quality, and export DAC-compatible relative `.m3u` / `.m3u8` playlists (`/` or `\` separators).

![LoKal-DAPper DAC Library with grouped folder tree and cover thumbnails](docs/screenshots/dac-files.png)

### 2. Safe Structure Reorganizer & Smart Placement
- **Mandatory dry-run preview**: reorganize your DAC library using FAT32/exFAT-safe templates (`{artist}/{album}/{track} - {title}`, `{album_artist}/{year} - {album}/...`, `{genre}/{artist}/...`, etc.) and review every `From → To` move before touching disk.
- **Smart Add to DAC (Author / Genre / Playlist)**: add owned local tracks or import purchased lossless `.zip` archives (e.g. Bandcamp/Qobuz downloads) directly into **Author Folders**, a **Playlist**, or **Both**, with optional **auto-genre nesting** and interactive **fuzzy-match disambiguation** when similar author folders (e.g. `Sweet Pain` vs `sweet Pain`) or multi-author tracks exist.

![LoKal-DAPper Structure Reorganizer dry-run diff](docs/screenshots/dac-reorganize.png)

### 3. Official Spotify Web API (OAuth 2.0 + PKCE) & DAC Cross-Matcher
- **Zero client secret, zero hidden browser window**: authenticates via loopback PKCE (`http://127.0.0.1:8989/login`) with automatic token refresh, `429 Retry-After` backoff, and read-only scopes (`user-library-read playlist-read-private playlist-read-collaborative user-read-private`).
- **Full library browsing**: paginated **Liked Songs**, **Playlists**, **Saved Albums**, and **Spotify Track Search**.
- **Fuzzy + quality-aware matching**: distinguishes **On DAC (Lossless)**, **On DAC (Lossy)**, **In Local Library**, and **Missing** tracks (handling filename-only tracks, multi-artist splits, and edition suffixes), with one-click **Sync Matched Local → DAC**, DAC `.m3u8` export, CSV/JSON export, and official lossless store links (Qobuz, Bandcamp, 7digital).

![LoKal-DAPper Spotify OAuth and Local/DAC Matcher](docs/screenshots/dac-spotify.png)

### 4. Lightweight Lite UI Mode & Fork-Safe Updates
- **Lite UI Mode (on by default)**: high-contrast dark slate palette, crisp sharp corners, opaque flat surfaces (zero frosted glass, zero blur filters, zero `framer-motion` route transitions, hidden guest login clutter), with a one-click **Lite UI: On / Off** toggle in the sidebar.
- **Focused 4-step setup**: pick theme/Lite UI, select your DAC & local music folders, optionally connect Spotify OAuth PKCE, and jump straight into **DAC / DAP**.
- **No upstream auto-updates**: startup auto-update checks are disabled and release metadata points exclusively to [`Emefedez/LoKal-DAPper`](https://github.com/Emefedez/LoKal-DAPper) so upstream updates never overwrite your fork.

---

## Quick Start

```bash
git clone https://github.com/Emefedez/LoKal-DAPper.git
cd LoKal-DAPper
npm install
npm run gen:icons && npx vite build
LOKAL_LOAD_DIST=1 ./node_modules/.bin/electron .
```

### Spotify OAuth Setup
1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an app.
2. Add `http://127.0.0.1:8989/login` under **Redirect URIs**.
3. In LoKal-DAPper (**DAC / DAP → Spotify Sync** or during first-run setup), paste your **Client ID** and click **Sign In with Spotify**.

### Tests

```bash
npm run test:electron-syntax
npm run test:dac-spotify
```

---

## License

[MIT](https://opensource.org/license/mit) — inherited from [lokal-music/desktop](https://github.com/lokal-music/desktop).
