'use strict'

// DAC / Portable Audio Player storage manager.
// Operates strictly inside an explicitly selected root folder (such as a mounted
// DAP/DAC SD card or internal storage), keeping it independent from Lokal's main
// music library while supporting metadata parsing, structure reorganization with
// dry-run previews, direct tag editing, duplicate inspection, DAC-friendly
// relative M3U/M3U8 playlists, and syncing owned local library files onto the DAC.

const fs = require('fs-extra')
const fsp = require('node:fs/promises')
const { COPYFILE_EXCL } = require('node:fs').constants
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const DAC_AUDIO_EXTS = new Set([
  '.flac', '.wav', '.aiff', '.aif', '.alac', '.ape', '.wv',
  '.dsf', '.dff', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wma',
])

const LOSSLESS_EXTS = new Set(['.flac', '.wav', '.aiff', '.aif', '.alac', '.ape', '.wv', '.dsf', '.dff'])
const DSD_EXTS = new Set(['.dsf', '.dff'])

const DEFAULT_TEMPLATE = '{artist}/{album}/{track} - {title}'

const TEMPLATE_PRESETS = [
  { id: 'artist-album', label: 'Artist / Album / Track - Title', template: '{artist}/{album}/{track} - {title}' },
  { id: 'album-artist-year', label: 'Album Artist / Year - Album / Track - Title', template: '{album_artist}/{year} - {album}/{track} - {title}' },
  { id: 'artist-flat', label: 'Artist / Title', template: '{artist}/{title}' },
  { id: 'genre-artist-album', label: 'Genre / Artist / Album / Track - Title', template: '{genre}/{artist}/{album}/{track} - {title}' },
  { id: 'format-artist-album', label: 'Format / Artist / Album / Track - Title', template: '{format}/{artist}/{album}/{track} - {title}' },
]

// Windows / FAT32 / exFAT reserved device names that hardware DACs reject or mangle.
const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

// OS / Android / DAP system clutter hidden by default during DAC scans.
const IGNORED_SYSTEM_ENTRIES = new Set([
  'android',
  'lost.dir',
  'system volume information',
  '$recycle.bin',
  '__macosx',
  'found.000',
  'thumbs.db',
  'desktop.ini',
])

function isIgnoredSystemEntry(name) {
  const raw = String(name || '')
  if (!raw || raw.startsWith('.')) return true
  return IGNORED_SYSTEM_ENTRIES.has(raw.toLowerCase())
}

function toPosix(relPath) {
  return String(relPath || '').split(path.sep).join('/')
}

/** Normalize artist/title strings for duplicate detection and cross-library matching. */
function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\((?:feat|ft|with)\.?[^)]*\)/gi, ' ')
    .replace(/\[(?:feat|ft|with)\.?[^\]]*\]/gi, ' ')
    .replace(/\((?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe|bonus|explicit|clean|radio edit|version|mono|stereo|live)[^)]*\)/gi, ' ')
    .replace(/\[(?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe|bonus|explicit|clean|radio edit|version|mono|stereo|live)[^\]]*\]/gi, ' ')
    .replace(/\s+-\s+(?:remaster(?:ed)?|single|radio|bonus|deluxe|live|mono|stereo).*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function primaryArtist(artist) {
  return String(artist || '').split(/[,;]|\s+(?:feat\.|ft\.|&|x|and)\s+/i)[0].trim()
}

/**
 * Sanitize a single path segment so it is safe on FAT32 / exFAT SD cards used by
 * portable DACs/DAPs (no illegal characters, no trailing dots/spaces, bounded length).
 */
function sanitizeSegment(raw, fallback = 'Unknown') {
  let clean = String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '')
  if (!clean) clean = fallback
  if (RESERVED_NAMES.has(clean.toUpperCase())) clean = `${clean}_`
  if (clean.length > 110) clean = clean.slice(0, 110).replace(/[.\s]+$/, '') || fallback
  return clean
}

/**
 * Strictly resolve `target` inside `rootPath`, rejecting path traversal (`..`)
 * and symlinks that escape the DAC root.
 */
function resolveInsideRoot(rootPath, target, { allowRoot = false } = {}) {
  if (!rootPath || typeof rootPath !== 'string') throw new Error('DAC folder is not configured.')
  const resolvedRoot = path.resolve(rootPath)
  const raw = String(target ?? '').trim()
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(resolvedRoot, raw)
  const rel = path.relative(resolvedRoot, candidate)
  if (!rel) {
    if (allowRoot) return { root: resolvedRoot, full: resolvedRoot, relative: '' }
    throw new Error('Operation cannot target the DAC root directory itself.')
  }
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes the configured DAC root: ${target}`)
  }
  return { root: resolvedRoot, full: candidate, relative: toPosix(rel) }
}

async function assertRealPathInsideRoot(rootPath, targetFull) {
  const realRoot = await fsp.realpath(path.resolve(rootPath))
  let probe = path.resolve(targetFull)
  while (!(await fs.pathExists(probe))) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  const realProbe = await fsp.realpath(probe)
  const rel = path.relative(realRoot, realProbe)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved symlink escapes the configured DAC root.')
  }
}

async function readStorageCapacity(targetPath) {
  try {
    const stats = await fsp.statfs(targetPath)
    const blockSize = Number(stats.bsize) || 4096
    const totalBytes = (Number(stats.blocks) || 0) * blockSize
    const freeBytes = (Number(stats.bavail ?? stats.bfree) || 0) * blockSize
    const usedBytes = Math.max(0, totalBytes - freeBytes)
    return { totalBytes, freeBytes, usedBytes }
  } catch {
    return { totalBytes: 0, freeBytes: 0, usedBytes: 0 }
  }
}

/** Detect likely removable storage / DAC mount points (internal storage + SD cards) across Linux, macOS, and Windows. */
async function detectMountedDevices() {
  const candidates = []
  const seen = new Set()

  const inferStorageRole = async (resolvedPath, label, totalBytes) => {
    const lower = String(label || '').toLowerCase()
    if (/sd[-_\s]?card|microsd|tf[-_\s]?card|\bexternal\b/i.test(lower)) return 'sd'
    if (/\binternal\b/i.test(lower)) return 'internal'
    // Generic "disk" / unnamed FAT/exFAT removable volumes (e.g. DAP SD card LUN or card reader)
    if (lower === 'disk' || /^sd[a-z]\d*$/i.test(lower)) return 'sd'
    // Check for DAP markers (e.g. Snowsky/FiiO Echo Mini stores `.echo` on its SD card)
    try {
      const hasEcho = await fs.pathExists(path.join(resolvedPath, '.echo'))
      if (hasEcho && totalBytes >= 16 * 1024 * 1024 * 1024) return 'sd'
    } catch {}
    if (/echo\s*mini|walkman|hiby|shanling|fiio|ibasso|astell|dap/i.test(lower) && totalBytes > 0 && totalBytes < 24 * 1024 * 1024 * 1024) {
      return 'internal'
    }
    return 'removable'
  }

  const addCandidate = async (mountPath, label, roleHint = null) => {
    const resolved = path.resolve(mountPath)
    if (seen.has(resolved)) return
    try {
      const stat = await fsp.stat(resolved)
      if (!stat.isDirectory()) return
      seen.add(resolved)
      const cap = await readStorageCapacity(resolved)
      const name = label || path.basename(resolved) || resolved
      const storageRole = roleHint || await inferStorageRole(resolved, name, cap.totalBytes)
      candidates.push({
        path: resolved,
        name,
        storageRole,
        ...cap,
      })
    } catch {}
  }

  if (process.platform === 'linux') {
    const info = os.userInfo()
    const user = info.username
    const bases = [`/run/media/${user}`, `/media/${user}`, '/media', '/mnt']
    for (const base of bases) {
      let entries = []
      try { entries = await fsp.readdir(base, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
        if (entry.name.startsWith('.')) continue
        await addCandidate(path.join(base, entry.name), entry.name)
      }
    }
    // Also surface MTP DAP mounts (often expose separate "Internal shared storage" and "SD card" roots)
    if (typeof info.uid === 'number') {
      const gvfsBase = `/run/user/${info.uid}/gvfs`
      let gvfsEntries = []
      try { gvfsEntries = await fsp.readdir(gvfsBase, { withFileTypes: true }) } catch {}
      for (const entry of gvfsEntries) {
        if (!entry.isDirectory() || !/^mtp:/i.test(entry.name)) continue
        const mtpRoot = path.join(gvfsBase, entry.name)
        let storageDirs = []
        try { storageDirs = await fsp.readdir(mtpRoot, { withFileTypes: true }) } catch {}
        const dirs = storageDirs.filter(d => d.isDirectory() && !d.name.startsWith('.'))
        if (dirs.length) {
          for (const sub of dirs) {
            const subRole = /sd|card|external/i.test(sub.name) ? 'sd' : (/internal/i.test(sub.name) ? 'internal' : 'removable')
            await addCandidate(path.join(mtpRoot, sub.name), sub.name, subRole)
          }
        } else {
          await addCandidate(mtpRoot, entry.name)
        }
      }
    }
  } else if (process.platform === 'darwin') {
    try {
      const entries = await fsp.readdir('/Volumes', { withFileTypes: true })
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'Macintosh HD') continue
        await addCandidate(path.join('/Volumes', entry.name), entry.name)
      }
    } catch {}
  } else if (process.platform === 'win32') {
    try {
      const exec = require('node:util').promisify(require('node:child_process').execFile)
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_LogicalDisk -Filter "DriveType = 2 OR DriveType = 3" | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress'],
      { timeout: 7000, windowsHide: true })
      const volumes = JSON.parse(stdout || '[]')
      for (const volume of [volumes].flat()) {
        if (!/^[D-Z]:$/i.test(volume.DeviceID)) continue
        await addCandidate(volume.DeviceID + '\\', volume.VolumeName || volume.DeviceID)
        const candidate = candidates.find(item => item.path === volume.DeviceID + '\\')
        if (candidate && Number(volume.Size)) {
          candidate.totalBytes = Number(volume.Size)
          candidate.freeBytes = Number(volume.FreeSpace) || 0
          candidate.usedBytes = candidate.totalBytes - candidate.freeBytes
          candidate.storageRole = await inferStorageRole(candidate.path, candidate.name, candidate.totalBytes)
        }
      }
    } catch {
      for (let code = 68; code <= 90; code++) {
        const drive = `${String.fromCharCode(code)}:\\`
        await addCandidate(drive, `${String.fromCharCode(code)}:`)
      }
    }
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name))
  return candidates
}

function classifyQuality({ ext, lossless, sampleRate, bitsPerSample, bitrate }) {
  const lower = String(ext || '').toLowerCase()
  const isLossless = Boolean(lossless) || LOSSLESS_EXTS.has(lower)
  if (DSD_EXTS.has(lower)) return 'hires'
  if (isLossless) {
    if ((Number(bitsPerSample) || 0) >= 24 || (Number(sampleRate) || 0) > 48000) return 'hires'
    return 'lossless'
  }
  const kbps = Number(bitrate) ? (bitrate > 10000 ? Math.round(bitrate / 1000) : Math.round(bitrate)) : 0
  if (kbps >= 256) return 'high'
  return 'low'
}

function formatQualityBadge(track) {
  const ext = String(track.ext || '').replace(/^\./, '').toUpperCase() || 'AUDIO'
  if (DSD_EXTS.has(String(track.ext || '').toLowerCase())) return ext
  if (track.lossless) {
    const bits = track.bitsPerSample ? `${track.bitsPerSample}-bit` : ''
    const khz = track.sampleRate ? `${(track.sampleRate / 1000).toFixed(track.sampleRate % 1000 === 0 ? 0 : 1)}kHz` : ''
    return [ext, bits, khz].filter(Boolean).join(' ')
  }
  const kbps = track.bitrate ? `${track.bitrate}kbps` : ''
  return [ext, kbps].filter(Boolean).join(' ')
}

function qualityScore(track) {
  const tierWeight = { hires: 4000, lossless: 3000, high: 2000, low: 1000 }[track.qualityTier] || 0
  const detail = tierWeight >= 3000
    ? (Number(track.bitsPerSample) || 0) * 10 + Math.round((Number(track.sampleRate) || 0) / 1000)
    : Number(track.bitrate) || 0
  return tierWeight + Math.max(0, Math.min(999, detail))
}

const COVER_FILENAMES = new Set([
  'cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp',
  'folder.jpg', 'folder.jpeg', 'folder.png', 'folder.webp',
  'front.jpg', 'front.jpeg', 'front.png', 'front.webp',
  'album.jpg', 'album.jpeg', 'album.png', 'album.webp',
  'artwork.jpg', 'artwork.jpeg', 'artwork.png', 'artwork.webp',
])

async function makeThumbDataUrl(input, mimeFallback = 'image/jpeg') {
  try {
    const sharp = require('sharp')
    const buf = await sharp(input)
      .resize(128, 128, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 78 })
      .toBuffer()
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    try {
      const raw = Buffer.isBuffer(input) ? input : await fsp.readFile(input)
      if (raw.length > 256 * 1024) return null
      return `data:${mimeFallback};base64,${raw.toString('base64')}`
    } catch {
      return null
    }
  }
}

function buildFolderTree(rootPath, tracks, allDirs) {
  const root = {
    name: path.basename(rootPath) || rootPath,
    relativePath: '',
    trackCount: 0,
    totalBytes: 0,
    artworkKey: null,
    children: new Map(),
  }

  const ensureNode = (relDir) => {
    if (!relDir) return root
    const parts = toPosix(relDir).split('/').filter(Boolean)
    let node = root
    let currentPath = ''
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part
      if (!node.children.has(part)) {
        node.children.set(part, {
          name: part,
          relativePath: currentPath,
          trackCount: 0,
          totalBytes: 0,
          artworkKey: null,
          children: new Map(),
        })
      }
      node = node.children.get(part)
    }
    return node
  }

  for (const dir of allDirs) ensureNode(dir)

  for (const track of tracks) {
    const parts = track.folder ? track.folder.split('/').filter(Boolean) : []
    let node = root
    node.trackCount += 1
    node.totalBytes += track.size || 0
    if (!node.artworkKey && track.artworkKey) node.artworkKey = track.artworkKey
    for (const part of parts) {
      node = node.children.get(part) || ensureNode(track.folder)
      if (!node) break
      node.trackCount += 1
      node.totalBytes += track.size || 0
      if (!node.artworkKey && track.artworkKey) node.artworkKey = track.artworkKey
    }
  }

  const serialize = (node) => ({
    name: node.name,
    relativePath: node.relativePath,
    trackCount: node.trackCount,
    totalBytes: node.totalBytes,
    artworkKey: node.artworkKey,
    children: [...node.children.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(serialize),
  })

  return serialize(root)
}

function findDuplicates(tracks) {
  const byKey = new Map()
  for (const track of tracks) {
    const artistKey = normalizeKey(primaryArtist(track.artist))
    const titleKey = normalizeKey(track.title)
    if (!titleKey) continue
    const key = `${artistKey || '_'}::${titleKey}`
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(track)
  }

  const groups = []
  for (const [key, items] of byKey.entries()) {
    if (items.length < 2) continue
    const sorted = [...items].sort((a, b) => qualityScore(b) - qualityScore(a) || (b.size || 0) - (a.size || 0))
    groups.push({
      key,
      title: sorted[0].title,
      artist: sorted[0].artist,
      recommendedKeep: sorted[0].relativePath,
      tracks: sorted,
    })
  }
  groups.sort((a, b) => b.tracks.length - a.tracks.length || a.title.localeCompare(b.title))
  return groups
}

function fallbackTagsFromPath(relativePath) {
  const posix = toPosix(relativePath)
  const parts = posix.split('/')
  const filename = parts[parts.length - 1] || ''
  const stem = filename.replace(/\.[^.]+$/, '')
  const withoutTrackNum = stem.replace(/^\d{1,3}\s*[-._)\s]+\s*/, '')
  const trackMatch = stem.match(/^(\d{1,3})\s*[-._)\s]+\s*(.+)$/)
  const trackNo = trackMatch ? Number(trackMatch[1]) : null
  // Handle "Artist - Title" filenames when tags are missing or generic.
  const dashSplit = withoutTrackNum.match(/^(.+?)\s+-\s+(.+)$/)
  const parsedArtist = dashSplit ? dashSplit[1].trim() : ''
  const title = (dashSplit ? dashSplit[2] : (trackMatch ? trackMatch[2] : stem)).trim() || stem
  const album = parts.length >= 2 ? parts[parts.length - 2] : ''
  const artist = parsedArtist || (parts.length >= 3 ? parts[parts.length - 3] : (parts.length === 2 ? parts[0] : ''))
  return { title, artist, album, trackNo }
}

/** Split multi-author strings ("A, B", "A feat. B", "A & B", "A / B") into distinct author names. */
function splitAuthors(raw) {
  const s = String(raw || '').trim()
  if (!s) return []
  const parts = s
    .split(/\s*(?:,|;|\/|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b|\b&\b)\s*/i)
    .map(p => p.trim())
    .filter(Boolean)
  const seen = new Set()
  const unique = []
  for (const p of parts) {
    const k = normalizeKey(p)
    if (!k || seen.has(k)) continue
    seen.add(k)
    unique.push(p)
  }
  return unique
}

/** Normalized Levenshtein similarity in [0, 1] for fuzzy folder/track matching. */
function stringSimilarity(a, b) {
  const x = normalizeKey(a)
  const y = normalizeKey(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.includes(y) || y.includes(x)) {
    const ratio = Math.min(x.length, y.length) / Math.max(x.length, y.length)
    return 0.72 + ratio * 0.25
  }
  const m = x.length
  const n = y.length
  if (Math.abs(m - n) > Math.max(m, n) * 0.5) return 0
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  let curr = new Array(n + 1)
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return Math.max(0, 1 - prev[n] / Math.max(m, n))
}

function looksSpanishTrack(track) {
  const sample = `${track?.title || ''} ${track?.artist || ''} ${track?.album || ''}`.trim()
  if (!sample) return false
  if (/[áéíóúñü¿¡]/i.test(sample)) return true
  return /\b(?:el|la|los|las|de|del|una|que|para|con|sin|por|corazon|noche|vida|amor|todo|nada|cuando|siempre|nunca|mujer|hombre|fuego|sangre|tierra|loca|solo|sola)\b/i.test(sample)
}

function rankGenreCandidates(candidates, track) {
  if (!Array.isArray(candidates) || candidates.length < 2) return candidates
  const spanish = looksSpanishTrack(track)
  const isSpanishFolder = (c) => /\b(?:español|espanol|spanish|castellano|latino|hispano)\b/i.test(`${c.name} ${c.relativePath}`)
  const isIntlFolder = (c) => /\b(?:internacional|international|english|ingles|inglés|anglo|global|world)\b/i.test(`${c.name} ${c.relativePath}`)
  return [...candidates].sort((a, b) => {
    const aBonus = spanish ? (isSpanishFolder(a) ? 2 : isIntlFolder(a) ? -1 : 0) : (isIntlFolder(a) ? 2 : isSpanishFolder(a) ? -2 : 0)
    const bBonus = spanish ? (isSpanishFolder(b) ? 2 : isIntlFolder(b) ? -1 : 0) : (isIntlFolder(b) ? 2 : isSpanishFolder(b) ? -2 : 0)
    return bBonus - aBonus || b.score - a.score || a.relativePath.localeCompare(b.relativePath)
  })
}

/** Collect all folder paths from a serialized folder tree node. */
function collectTreeFolders(node, out = []) {
  if (!node) return out
  if (node.relativePath) out.push(node.relativePath)
  for (const child of node.children || []) collectTreeFolders(child, out)
  return out
}

/**
 * Find fuzzy-matching existing folders on the DAC for a given name (author or genre).
 * Catches case duplicates like "Sweet Pain" vs "sweet Pain" and near-matches.
 */
function findFuzzyFolderMatches(existingFolders, targetName, { minScore = 0.78 } = {}) {
  const normTarget = normalizeKey(targetName)
  if (!normTarget) return []
  const matches = []
  for (const rel of existingFolders || []) {
    const base = rel.split('/').pop() || ''
    const score = stringSimilarity(base, targetName)
    if (score >= minScore) {
      matches.push({ relativePath: rel, name: base, score, exactCase: base === targetName, exactNormalized: normalizeKey(base) === normTarget })
    }
  }
  matches.sort((a, b) => b.score - a.score || (b.exactCase ? 1 : 0) - (a.exactCase ? 1 : 0) || a.relativePath.localeCompare(b.relativePath))
  return matches
}

/**
 * Plan smart placement of tracks onto the DAC:
 *  - placementMode: 'author' | 'playlist' | 'both'
 *  - useGenreFolders: boolean (nest under Genre/Author/ when true)
 *  - Detects fuzzy author folder collisions (e.g. "Sweet Pain" & "sweet Pain"),
 *    multi-author tracks, and missing/ambiguous genres so the UI can ask the user!
 */
function placementQualityScore(tr) {
  const fp = String(tr.file_path || tr.filePath || tr.relativePath || '')
  const ext = path.extname(fp).toLowerCase()
  const lossless = Boolean(tr.lossless) || LOSSLESS_EXTS.has(ext)
  const bitrateRaw = Number(tr.bitrate) || 0
  const bitrate = bitrateRaw ? (bitrateRaw > 10000 ? Math.round(bitrateRaw / 1000) : Math.round(bitrateRaw)) : 0
  const tier = tr.qualityTier || classifyQuality({
    ext, lossless,
    sampleRate: tr.sampleRate || tr.sample_rate,
    bitsPerSample: tr.bitsPerSample || tr.bit_depth,
    bitrate,
  })
  return qualityScore({
    qualityTier: tier,
    bitsPerSample: tr.bitsPerSample || tr.bit_depth || 0,
    sampleRate: tr.sampleRate || tr.sample_rate || 0,
    bitrate,
  })
}

function makeDacSongMatcher(dacTracks) {
  // Index every song already on the DAC so duplicates are skipped by default.
  // Matches exact artist::title, or same title with an overlapping artist (tag, filename or folder).
  const dacBest = new Map()
  const dacByTitle = new Map()
  for (const d of dacTracks) {
    const titleKey = normalizeKey(d.title)
    const artistKey = normalizeKey(primaryArtist(d.artist))
    if (!titleKey) continue
    const score = placementQualityScore(d)
    const entry = { score, relativePath: d.relativePath, artistKey, pathKey: normalizeKey(d.relativePath) }
    const k = `${artistKey}::${titleKey}`
    const prev = dacBest.get(k)
    if (!prev || score > prev.score) dacBest.set(k, entry)
    if (!dacByTitle.has(titleKey)) dacByTitle.set(titleKey, [])
    dacByTitle.get(titleKey).push(entry)
  }
  return (tr) => {
    const titleKey = normalizeKey(tr.title)
    if (!titleKey) return null
    const wanted = [...new Set([normalizeKey(primaryArtist(tr.artist)), ...splitAuthors(tr.artist).map(normalizeKey)].filter(Boolean))]
    let best = null
    for (const a of wanted) {
      const hit = dacBest.get(`${a}::${titleKey}`)
      if (hit && (!best || hit.score > best.score)) best = hit
    }
    if (best) return best
    for (const e of dacByTitle.get(titleKey) || []) {
      const unknown = !e.artistKey || e.artistKey === 'unknown artist'
      const matches = unknown || !wanted.length || wanted.some(a =>
        e.artistKey.includes(a) || a.includes(e.artistKey) || stringSimilarity(e.artistKey, a) >= 0.85 || (` ${e.pathKey} `).includes(` ${a} `))
      if (matches && (!best || e.score > best.score)) best = e
    }
    return best
  }
}

function recordingKey(track) {
  const normalize = value => String(value || '').normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ')
  const title = normalize(track.title)
  const artist = normalize(track.artist)
  return title && artist ? JSON.stringify([artist, title, normalize(track.album)]) : ''
}

function lowerQualityCopies(track, candidates) {
  const key = recordingKey(track)
  if (!key) return []
  const score = placementQualityScore(track)
  return candidates.filter(candidate => recordingKey(candidate) === key &&
    (!(track.duration > 0 && candidate.duration > 0) || Math.abs(track.duration - candidate.duration) <= 3) &&
    placementQualityScore(candidate) < score)
}

function uniqueSyncTracks(tracks) {
  const best = new Map()
  for (const track of tracks) {
    const title = normalizeKey(track.title)
    const sourcePath = track.file_path || track.filePath || track.relativePath || track.id
    const key = title ? `${normalizeKey(primaryArtist(track.artist))}::${title}` : sourcePath
    const score = placementQualityScore(track)
    const previous = best.get(key)
    if (!previous || score > previous.score) best.set(key, { track, score })
  }
  return [...best.values()].map(({ track }) => track)
}

async function planSmartPlacement(rootPath, tracks = [], dacScan = null, {
  placementMode = 'author',
  useGenreFolders = false,
  playlistName = 'Synced Playlist',
  playlistDir = 'Playlists',
  includeQualityUpgrades = false,
  overrides = {}, // { [trackKey]: { authorFolder, genreFolder, skip } }
} = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const existingFolders = collectTreeFolders(dacScan?.tree, [])
  const existingFoldersLower = new Set(existingFolders.map(f => f.toLowerCase()))
  // Search both top-level and 2nd-level folders (e.g. "Musica/Rock Español") for genre folders
  const genreSearchFolders = existingFolders.filter(rel => rel.split('/').length <= 2)
  const existingGenres = new Set()
  for (const t of dacScan?.tracks || []) {
    if (t.genre) existingGenres.add(t.genre)
  }

  const findOnDac = makeDacSongMatcher(dacScan?.tracks || [])
  const uniqueTracks = uniqueSyncTracks(tracks)
  const existingByTitle = new Map()
  for (const track of dacScan?.tracks || []) {
    const key = recordingKey(track)
    if (!key) continue
    if (!existingByTitle.has(key)) existingByTitle.set(key, [])
    existingByTitle.get(key).push(track)
  }
  const occupied = new Set((dacScan?.tracks || []).map(track => toPosix(track.relativePath || '').toLowerCase()))
  const items = []
  let needsUserChoiceCount = 0
  let bytesNeeded = 0

  for (const tr of uniqueTracks) {
    const sourcePath = String(tr.file_path || tr.filePath || '').trim()
    const isLocalFile = Boolean(sourcePath) && !/^(ghost|stream):\/\//.test(sourcePath)
    const itemKey = String(tr.id || tr.relativePath || `${tr.artist}::${tr.title}`)
    const ov = overrides[itemKey] || {}

    const dacCopy = findOnDac(tr)
    const alreadyOnDac = Boolean(dacCopy)
    const betterQualityLocal = alreadyOnDac && placementQualityScore(tr) > dacCopy.score
    const isQualityUpgrade = betterQualityLocal && includeQualityUpgrades
    const effectiveSkip = ov.skip ?? (alreadyOnDac && !isQualityUpgrade)

    const authors = splitAuthors(tr.artist)
    const primary = authors[0] || 'Unknown Artist'
    const fullArtist = String(tr.artist || primary).trim()
    const rawGenre = String(tr.genre || '').trim()

    // Fuzzy-match existing author folders (e.g. both "Sweet Pain" and "sweet Pain")
    const authorCandidates = []
    const seenCand = new Set()
    for (const a of [primary, ...authors.slice(1), fullArtist]) {
      for (const m of findFuzzyFolderMatches(existingFolders, a, { minScore: 0.78 })) {
        if (!seenCand.has(m.relativePath)) {
          seenCand.add(m.relativePath)
          authorCandidates.push(m)
        }
      }
    }

    // Fuzzy-match existing genre folders (top-level or nested under e.g. Musica/), preferring
    // language-appropriate folders (e.g. English artists -> Rock Internacional, not Rock Español).
    const genreCandidates = rawGenre
      ? rankGenreCandidates(findFuzzyFolderMatches(genreSearchFolders, rawGenre, { minScore: 0.72 }), tr)
      : []

    const reasons = []
    if (placementMode !== 'playlist') {
      if (authorCandidates.length > 1) {
        reasons.push(`Multiple matching author folders found (${authorCandidates.map(c => c.relativePath).join(', ')})`)
      }
      if (authors.length > 1) {
        reasons.push(`Multiple authors (${authors.join(', ')})`)
      }
      if (useGenreFolders) {
        if (!rawGenre) reasons.push('No genre tag — choose a genre folder or leave ungrouped')
        else if (genreCandidates.length > 1) reasons.push(`Multiple matching genre folders (${genreCandidates.map(c => c.relativePath).join(', ')})`)
      }
    }

    const chosenGenre = ov.genreFolder !== undefined
      ? String(ov.genreFolder || '').trim()
      : (useGenreFolders ? (genreCandidates[0]?.relativePath || (rawGenre ? sanitizeSegment(rawGenre) : '')) : '')

    const chosenAuthorPath = ov.authorFolder !== undefined
      ? String(ov.authorFolder || '').trim()
      : (authorCandidates[0]?.relativePath || (chosenGenre ? `${chosenGenre}/${sanitizeSegment(primary)}` : sanitizeSegment(primary)))

    const ext = path.extname(sourcePath || tr.relativePath || '.flac').toLowerCase() || '.flac'
    const trackNum = Number(tr.track_num ?? tr.trackNo)
    const prefix = Number.isFinite(trackNum) && trackNum > 0 ? `${String(Math.floor(trackNum)).padStart(2, '0')} - ` : ''
    const fileName = `${prefix}${sanitizeSegment(tr.title, 'Untitled')}${ext}`

    let targetRel
    if (placementMode === 'playlist') {
      targetRel = `${sanitizeSegment(playlistDir, 'Playlists')}/${sanitizeSegment(playlistName, 'Synced Playlist')}/${fileName}`
    } else {
      const folderPart = chosenAuthorPath
        .split(/[\\/]+/)
        .filter(Boolean)
        .map(seg => sanitizeSegment(seg))
        .join('/')
      targetRel = folderPart ? `${folderPart}/${fileName}` : fileName
    }

    if (!effectiveSkip) {
      const base = targetRel.slice(0, -ext.length)
      for (let suffix = 2; occupied.has(targetRel.toLowerCase()); suffix += 1) {
        targetRel = `${base} (${suffix})${ext}`
      }
      occupied.add(targetRel.toLowerCase())
    }

    let size = Number(tr.size) || 0
    if (isLocalFile && !size) {
      try { size = (await fsp.stat(sourcePath)).size } catch {}
    }
    if (!effectiveSkip) bytesNeeded += size

    const needsReview = !effectiveSkip && reasons.length > 0 && ov.authorFolder === undefined && ov.genreFolder === undefined
    if (needsReview) needsUserChoiceCount += 1

    const targetDir = toPosix(path.dirname(targetRel))
    const willCreateFolder = targetDir !== '.' && Boolean(targetDir) && !existingFoldersLower.has(targetDir.toLowerCase())

    items.push({
      itemKey,
      trackId: tr.id,
      title: tr.title,
      artist: tr.artist,
      authors,
      genre: rawGenre,
      sourcePath,
      isLocalFile,
      size,
      targetRel,
      willCreateFolder,
      authorCandidates,
      genreCandidates,
      availableGenres: [...existingGenres].sort(),
      chosenAuthorPath,
      chosenGenre,
      lowerQualityDacCopies: lowerQualityCopies(tr, existingByTitle.get(recordingKey(tr)) || [])
        .map(({ relativePath, size, mtimeMs }) => ({ relativePath, size, mtimeMs })),
      isQualityUpgrade,
      duration: tr.duration,
      reasons,
      needsReview,
      alreadyOnDac,
      betterQualityLocal,
      existingDacPath: dacCopy?.relativePath || null,
      skip: effectiveSkip,
    })
  }

  const { dev, ino } = await fsp.stat(resolvedRoot)
  const capacity = await readStorageCapacity(resolvedRoot)
  return {
    rootPath: resolvedRoot,
    rootIdentity: { dev, ino },
    placementMode,
    useGenreFolders,
    playlistName,
    playlistDir,
    existingFolders: [...existingFolders].sort((a, b) => a.localeCompare(b)),
    items,
    needsUserChoiceCount,
    duplicateCount: tracks.length - uniqueTracks.length,
    bytesNeeded,
    freeBytes: capacity.freeBytes,
    fitsOnDevice: capacity.freeBytes === 0 || bytesNeeded <= capacity.freeBytes,
  }
}

async function applySmartPlacement(rootPath, plan, { onProgress } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const checkRoot = async () => {
    const current = await fsp.stat(resolvedRoot)
    if (plan.rootIdentity && (plan.rootIdentity.dev !== current.dev || plan.rootIdentity.ino !== current.ino)) {
      throw new Error('The DAP drive changed since the queue was prepared.')
    }
  }
  await checkRoot()
  const activeItems = (plan?.items || []).filter(it => !it.skip && it.isLocalFile)
  const copied = []
  const failed = []
  const playlistEntries = []
  let done = 0

  for (const item of activeItems) {
    try {
      await checkRoot()
      const dst = resolveInsideRoot(resolvedRoot, item.targetRel)
      await assertRealPathInsideRoot(resolvedRoot, dst.full)
      await fs.ensureDir(path.dirname(dst.full))
      await fsp.copyFile(item.sourcePath, dst.full, COPYFILE_EXCL)
      if (plan.removeReplacedCopies || plan.trashLowerQualityLocal) {
        const handle = await fsp.open(dst.full, 'r+')
        try { await handle.sync() } finally { await handle.close() }
      }
      copied.push({ title: item.title, artist: item.artist, relativeTo: dst.relative, sourcePath: item.sourcePath,
        trackId: item.trackId, lowerQualityDacCopies: item.lowerQualityDacCopies })
      playlistEntries.push({ relativePath: dst.relative, title: item.title, artist: item.artist, duration: item.duration })
    } catch (error) {
      failed.push({ title: item.title, artist: item.artist, relativeTo: item.targetRel, sourcePath: item.sourcePath, error: error.message })
    }
    done += 1
    if (onProgress) onProgress({ done, total: activeItems.length })
  }

  let playlistResult = null
  if ((plan?.placementMode === 'playlist' || plan?.placementMode === 'both') && playlistEntries.length) {
    playlistResult = await exportDacPlaylist(resolvedRoot, {
      name: plan.playlistName || 'Synced Playlist',
      playlistDir: plan.playlistDir || 'Playlists',
      tracks: playlistEntries,
      format: 'm3u8',
      separator: '/',
    })
  }

  const removedDuplicates = []
  const cleanupFailed = []
  if (plan?.removeReplacedCopies) {
    const destinations = new Set(copied.map(item => item.relativeTo.toLowerCase()))
    const candidates = new Map(copied.flatMap(item => (item.lowerQualityDacCopies || []).map(copy => [copy.relativePath, copy])))
    for (const [relativePath, copy] of candidates) {
      if (!relativePath || destinations.has(relativePath.toLowerCase())) continue
      try {
        await checkRoot()
        const previous = resolveInsideRoot(resolvedRoot, relativePath)
        await assertRealPathInsideRoot(resolvedRoot, previous.full)
        const stat = await fsp.lstat(previous.full)
        if (!stat.isFile() || stat.size !== copy.size || stat.mtimeMs !== copy.mtimeMs) {
          throw new Error('The lower-quality file changed since the queue was prepared.')
        }
        await fsp.unlink(previous.full)
        removedDuplicates.push(previous.relative)
      } catch (error) {
        if (error.code !== 'ENOENT') cleanupFailed.push({ path: relativePath, error: error.message })
      }
    }
  }

  return { copied, failed, playlistResult, removedDuplicates, cleanupFailed }
}

/**
 * Safely extract audio files from a purchased lossless .zip archive (e.g. Bandcamp/Qobuz)
 * into a temporary staging folder with strict zip-slip protection, then scan their tags
 * so they can be routed cleanly through planSmartPlacement -> applySmartPlacement.
 */
async function stageAudioArchive(zipPath, { parseFile } = {}) {
  const AdmZip = require('adm-zip')
  const stageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lokal-dapper-zip-'))
  const zip = new AdmZip(path.resolve(zipPath))
  let extracted = 0
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue
    const rawParts = toPosix(entry.entryName).split('/').filter(Boolean)
    if (rawParts.some(part => isIgnoredSystemEntry(part))) continue
    const ext = path.extname(entry.entryName).toLowerCase()
    if (!DAC_AUDIO_EXTS.has(ext) && !COVER_FILENAMES.has(path.basename(entry.entryName).toLowerCase())) continue
    // Prevent zip-slip traversal
    const safeRel = toPosix(entry.entryName).split('/').filter(s => s && s !== '.' && s !== '..').map(s => sanitizeSegment(s)).join('/')
    if (!safeRel) continue
    const outFull = path.resolve(stageDir, safeRel)
    if (!outFull.startsWith(stageDir + path.sep)) continue
    await fs.ensureDir(path.dirname(outFull))
    await fsp.writeFile(outFull, entry.getData())
    if (DAC_AUDIO_EXTS.has(ext)) extracted += 1
  }
  if (!extracted) {
    await fs.remove(stageDir).catch(() => {})
    throw new Error('No supported audio files found inside this ZIP archive.')
  }
  const scanned = await scanDacRoot(stageDir, { parseFile })
  return { stageDir, tracks: scanned.tracks }
}

/**
 * Scan a DAC folder recursively, extracting technical audio metadata and folder structure.
 * `parseFile` can be injected for unit tests.
 */
async function scanDacRoot(rootPath, { parseFile, onProgress, includeSystem = false } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  if (!(await fs.pathExists(resolvedRoot))) {
    throw new Error(`DAC folder does not exist: ${resolvedRoot}`)
  }
  const rootStat = await fsp.stat(resolvedRoot)
  if (!rootStat.isDirectory()) {
    throw new Error(`DAC path is not a directory: ${resolvedRoot}`)
  }

  let parseAudio = parseFile
  if (!parseAudio) {
    const mm = require('../musicMetadata')
    parseAudio = (fp) => mm.parseFile(fp, { duration: true, skipCovers: false })
  }

  const audioFiles = []
  const allDirs = []
  const folderCoverFiles = new Map() // relFolder -> full cover file path
  const pending = [resolvedRoot]
  const visited = new Set()

  while (pending.length) {
    const dir = pending.pop()
    if (visited.has(dir)) continue
    visited.add(dir)
    let entries
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { continue }
    const relDir = toPosix(path.relative(resolvedRoot, dir))
    for (const entry of entries) {
      if (!includeSystem && isIgnoredSystemEntry(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        pending.push(full)
        allDirs.push(toPosix(path.relative(resolvedRoot, full)))
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase()
        const ext = path.extname(lower)
        if (DAC_AUDIO_EXTS.has(ext)) audioFiles.push(full)
        else if (COVER_FILENAMES.has(lower) && !folderCoverFiles.has(relDir)) folderCoverFiles.set(relDir, full)
      }
    }
  }

  // Deduplicated artwork cache (key -> data URL) so tracks in the same album/folder share 1 thumbnail.
  const artworks = {}
  for (const [relDir, coverFile] of folderCoverFiles.entries()) {
    const key = `dir:${relDir || '.'}`
    const ext = path.extname(coverFile).toLowerCase()
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
    const thumb = await makeThumbDataUrl(coverFile, mime)
    if (thumb) artworks[key] = thumb
  }

  audioFiles.sort((a, b) => a.localeCompare(b))
  const tracks = []
  const formatCounts = {}
  const qualityCounts = { hires: 0, lossless: 0, high: 0, low: 0 }
  let totalBytes = 0
  let totalDuration = 0

  const CONCURRENCY = 6
  let processed = 0
  const results = new Array(audioFiles.length)

  async function processOne(index) {
    const fullPath = audioFiles[index]
    const relativePath = toPosix(path.relative(resolvedRoot, fullPath))
    const folder = toPosix(path.dirname(relativePath))
    const ext = path.extname(fullPath).toLowerCase()
    const stat = await fsp.stat(fullPath).catch(() => ({ size: 0, mtimeMs: 0 }))
    const fallback = fallbackTagsFromPath(relativePath)

    let meta = null
    try { meta = await parseAudio(fullPath) } catch {}
    const common = meta?.common || {}
    const format = meta?.format || {}

    const title = String(common.title || fallback.title || path.basename(fullPath, ext)).trim()
    const artist = String(
      (Array.isArray(common.artists) && common.artists.length ? common.artists.join(', ') : common.artist) ||
      fallback.artist || 'Unknown Artist'
    ).trim()
    const album = String(common.album || fallback.album || 'Unknown Album').trim()
    const albumArtist = String(common.albumartist || artist || 'Unknown Artist').trim()
    const trackNo = Number(common.track?.no) || fallback.trackNo || null
    const discNo = Number(common.disk?.no) || null
    const year = Number(common.year) || null
    const genre = Array.isArray(common.genre) ? String(common.genre[0] || '').trim() : String(common.genre || '').trim()

    const sampleRate = Number(format.sampleRate) || null
    const bitsPerSample = Number(format.bitsPerSample) || null
    const rawBitrate = Number(format.bitrate) || 0
    const bitrate = rawBitrate ? (rawBitrate > 10000 ? Math.round(rawBitrate / 1000) : Math.round(rawBitrate)) : null
    const channels = Number(format.numberOfChannels) || null
    const duration = Number(format.duration) || 0
    const lossless = Boolean(format.lossless) || LOSSLESS_EXTS.has(ext)
    const codec = String(format.codec || format.container || ext.slice(1).toUpperCase()).trim()
    const qualityTier = classifyQuality({ ext, lossless, sampleRate, bitsPerSample, bitrate })

    const cleanFolder = folder === '.' ? '' : folder
    const dirArtKey = `dir:${cleanFolder || '.'}`
    let artworkKey = artworks[dirArtKey] ? dirArtKey : null
    if (!artworkKey && Array.isArray(common.picture) && common.picture[0]?.data) {
      const pic = common.picture[0]
      const albumArtKey = `alb:${cleanFolder || '_'}::${normalizeKey(album) || path.basename(fullPath, ext)}`
      if (!artworks[albumArtKey]) {
        const thumb = await makeThumbDataUrl(Buffer.from(pic.data), pic.format || 'image/jpeg')
        if (thumb) artworks[albumArtKey] = thumb
      }
      if (artworks[albumArtKey]) artworkKey = albumArtKey
    }

    const item = {
      id: crypto.createHash('sha1').update(relativePath).digest('hex').slice(0, 16),
      filePath: fullPath,
      relativePath,
      folder: cleanFolder,
      fileName: path.basename(fullPath),
      ext,
      size: Number(stat.size) || 0,
      mtimeMs: Number(stat.mtimeMs) || 0,
      title,
      artist,
      album,
      albumArtist,
      trackNo,
      discNo,
      year,
      genre,
      codec,
      sampleRate,
      bitsPerSample,
      bitrate,
      channels,
      duration,
      lossless,
      qualityTier,
      qualityLabel: formatQualityBadge({ ext, lossless, sampleRate, bitsPerSample, bitrate }),
      artworkKey,
    }
    results[index] = item
    processed += 1
    if (onProgress && (processed % 15 === 0 || processed === audioFiles.length)) {
      onProgress({ done: processed, total: audioFiles.length })
    }
  }

  let cursor = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, audioFiles.length)) }, async () => {
    while (cursor < audioFiles.length) {
      const idx = cursor++
      await processOne(idx)
    }
  })
  await Promise.all(workers)

  for (const item of results) {
    if (!item) continue
    tracks.push(item)
    totalBytes += item.size
    totalDuration += item.duration
    const fmt = item.ext.replace(/^\./, '').toUpperCase()
    formatCounts[fmt] = (formatCounts[fmt] || 0) + 1
    qualityCounts[item.qualityTier] = (qualityCounts[item.qualityTier] || 0) + 1
  }

  const capacity = await readStorageCapacity(resolvedRoot)
  const tree = buildFolderTree(resolvedRoot, tracks, allDirs)
  const duplicates = findDuplicates(tracks)

  return {
    rootPath: resolvedRoot,
    scannedAt: Date.now(),
    tracks,
    tree,
    artworks,
    duplicates,
    summary: {
      totalTracks: tracks.length,
      totalFolders: allDirs.length,
      totalBytes,
      totalDuration,
      formatCounts,
      qualityCounts,
      duplicateGroups: duplicates.length,
      capacityTotalBytes: capacity.totalBytes,
      freeBytes: capacity.freeBytes,
      usedBytes: capacity.usedBytes,
    },
  }
}

/** Render a target relative path on the DAC from a track and folder template. */
function renderTemplatePath(track, template = DEFAULT_TEMPLATE) {
  const tpl = String(template || DEFAULT_TEMPLATE).trim() || DEFAULT_TEMPLATE
  const ext = String(track.ext || path.extname(track.filePath || track.file_path || track.relativePath || '') || '.flac').toLowerCase()
  const trackNum = Number(track.trackNo ?? track.track_num)
  const discNum = Number(track.discNo ?? track.disc_num)
  const paddedTrack = Number.isFinite(trackNum) && trackNum > 0 ? String(Math.floor(trackNum)).padStart(2, '0') : '00'
  const paddedDisc = Number.isFinite(discNum) && discNum > 0 ? `${Math.floor(discNum)}-` : ''

  const tokens = {
    artist: sanitizeSegment(track.artist, 'Unknown Artist'),
    album_artist: sanitizeSegment(track.albumArtist || track.album_artist || track.artist, 'Unknown Artist'),
    album: sanitizeSegment(track.album, 'Unknown Album'),
    title: sanitizeSegment(track.title, 'Untitled'),
    track: paddedTrack,
    disc: paddedDisc,
    year: Number(track.year) > 0 ? String(track.year) : 'Unknown Year',
    genre: sanitizeSegment(track.genre, 'Unsorted'),
    format: sanitizeSegment(ext.replace(/^\./, '').toUpperCase(), 'AUDIO'),
  }

  const rawSegments = tpl.split(/[\\/]+/).filter(Boolean)
  const segments = rawSegments.map((seg, idx) => {
    const replaced = seg.replace(/\{([a-z_]+)\}/gi, (_, key) => tokens[key.toLowerCase()] ?? '')
    return sanitizeSegment(replaced, idx === rawSegments.length - 1 ? tokens.title : 'Folder')
  })

  if (!segments.length) segments.push(tokens.title)
  segments[segments.length - 1] = `${segments[segments.length - 1]}${ext}`
  return segments.join('/')
}

/**
 * Compute a dry-run reorganization plan without touching any files on disk.
 * Resolves filename collisions deterministically with ` (2)`, ` (3)`, etc.
 */
function planReorganize(rootPath, tracks, template = DEFAULT_TEMPLATE) {
  const resolvedRoot = path.resolve(rootPath)
  const usedTargets = new Set()
  const operations = []
  let unchanged = 0

  for (const track of tracks || []) {
    const currentRel = toPosix(track.relativePath || path.relative(resolvedRoot, track.filePath))
    const baseRel = renderTemplatePath(track, template)
    let targetRel = baseRel
    let counter = 2
    while (usedTargets.has(targetRel.toLowerCase())) {
      const ext = path.extname(baseRel)
      const stem = baseRel.slice(0, baseRel.length - ext.length)
      targetRel = `${stem} (${counter++})${ext}`
    }
    usedTargets.add(targetRel.toLowerCase())

    const changed = currentRel !== targetRel
    if (!changed) {
      unchanged += 1
      continue
    }
    operations.push({
      id: track.id || currentRel,
      relativeFrom: currentRel,
      relativeTo: targetRel,
      from: path.join(resolvedRoot, currentRel),
      to: path.join(resolvedRoot, targetRel),
      size: track.size || 0,
    })
  }

  return {
    rootPath: resolvedRoot,
    template: String(template || DEFAULT_TEMPLATE),
    operations,
    unchanged,
    totalScanned: (tracks || []).length,
  }
}

/**
 * Smartly gather misplaced or loose tracks into matching existing artist folders
 * (e.g. loose "Ibán" -> existing "Musica/Rap/Iban") or group repeated loose tracks
 * from the same artist inside their current parent folder (e.g. 2+ loose "Metrika"
 * tracks in "Musica/Rap" -> "Musica/Rap/Metrika/"), preserving the rest of the DAC layout.
 */
function planSmartSort(rootPath, tracks = [], dacScan = null, { groupLooseMin = 2, onlyExisting = false } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const existingFolders = collectTreeFolders(dacScan?.tree, [])
  const existingFoldersLower = new Set(existingFolders.map(f => f.toLowerCase()))
  const list = Array.isArray(tracks) ? tracks : []

  // Distinct primary artists per folder: a nested folder with a single artist is a dedicated
  // artist/album folder (e.g. "Metal/DOOM (2016)", "Rap/The Eminem Show - Eminem").
  const folderArtists = new Map()
  for (const tr of list) {
    const k = normalizeKey(primaryArtist(tr.artist))
    if (!k || k === 'unknown artist') continue
    const f = toPosix(tr.folder || '')
    if (!folderArtists.has(f)) folderArtists.set(f, new Set())
    folderArtists.get(f).add(k)
  }
  const belongsToFolder = (folder, artist, normArtist) => {
    if (!folder) return false
    const baseFolder = folder.split('/').pop()
    if (stringSimilarity(baseFolder, artist) >= 0.82) return true
    const normBase = normalizeKey(baseFolder)
    if (normArtist && (` ${normBase} `).includes(` ${normArtist} `)) return true // "Album - Artist"
    for (const a of splitAuthors(artist)) {
      const k = normalizeKey(a)
      if (k && (` ${normBase} `).includes(` ${k} `)) return true
    }
    return folder.includes('/') && (folderArtists.get(folder)?.size || 0) === 1
  }

  // Count how many tracks in each folder share the same normalized primary artist
  // (excluding tracks already sitting inside a folder named after that artist).
  const looseCounts = new Map() // `${folder}::${normArtist}` -> count
  for (const tr of list) {
    const artist = primaryArtist(tr.artist)
    const normArtist = normalizeKey(artist)
    if (!normArtist || normArtist === 'unknown artist') continue
    const folder = toPosix(tr.folder || '')
    if (belongsToFolder(folder, artist, normArtist)) continue
    const key = `${folder}::${normArtist}`
    looseCounts.set(key, (looseCounts.get(key) || 0) + 1)
  }

  const usedTargets = new Set(list.map(t => toPosix(t.relativePath || '').toLowerCase()))
  const operations = []
  let unchanged = 0

  for (const tr of list) {
    const currentRel = toPosix(tr.relativePath || path.relative(resolvedRoot, tr.filePath))
    const folder = toPosix(tr.folder || '')
    const baseFolder = folder ? folder.split('/').pop() : ''
    const fileName = tr.fileName || path.basename(currentRel)
    const artist = primaryArtist(tr.artist)
    const normArtist = normalizeKey(artist)

    if (!normArtist || normArtist === 'unknown artist') {
      unchanged += 1
      continue
    }

    // Already inside a folder matching its own artist -> leave untouched
    if (belongsToFolder(folder, artist, normArtist)) {
      unchanged += 1
      continue
    }

    // 1) Check existing folders matching this artist (prefer one under the same parent folder if present)
    const matches = findFuzzyFolderMatches(existingFolders, artist, { minScore: 0.82 })
      .sort((a, b) => {
        const aSameParent = folder && (a.relativePath.startsWith(`${folder}/`) || path.posix.dirname(a.relativePath) === folder) ? 1 : 0
        const bSameParent = folder && (b.relativePath.startsWith(`${folder}/`) || path.posix.dirname(b.relativePath) === folder) ? 1 : 0
        return bSameParent - aSameParent || b.score - a.score || a.relativePath.localeCompare(b.relativePath)
      })

    let targetFolder = null
    let reason = ''
    let willCreateFolder = false

    if (matches.length > 0 && matches[0].relativePath !== folder) {
      targetFolder = matches[0].relativePath
      reason = matches.length > 1
        ? `Matched existing folder (${matches.map(m => m.relativePath).join(', ')})`
        : `Existing artist folder`
      willCreateFolder = false
    } else if (!onlyExisting) {
      const count = looseCounts.get(`${folder}::${normArtist}`) || 0
      if (count >= Math.max(2, Number(groupLooseMin) || 2)) {
        const safeArtist = sanitizeSegment(artist, 'Artist')
        targetFolder = folder ? `${folder}/${safeArtist}` : safeArtist
        willCreateFolder = !existingFoldersLower.has(targetFolder.toLowerCase())
        reason = `Group ${count} loose ${artist} tracks`
      }
    }

    if (!targetFolder || targetFolder === folder) {
      unchanged += 1
      continue
    }

    const baseRel = `${targetFolder}/${fileName}`
    let targetRel = baseRel
    let counter = 2
    while (usedTargets.has(targetRel.toLowerCase()) && targetRel.toLowerCase() !== currentRel.toLowerCase()) {
      const ext = path.extname(baseRel)
      const stem = baseRel.slice(0, baseRel.length - ext.length)
      targetRel = `${stem} (${counter++})${ext}`
    }
    if (targetRel === currentRel) {
      unchanged += 1
      continue
    }
    usedTargets.add(targetRel.toLowerCase())

    operations.push({
      id: tr.id || currentRel,
      title: tr.title,
      artist: tr.artist,
      fileName,
      relativeFrom: currentRel,
      relativeTo: targetRel,
      targetFolder,
      from: path.join(resolvedRoot, currentRel),
      to: path.join(resolvedRoot, targetRel),
      size: tr.size || 0,
      reason,
      willCreateFolder,
      candidates: matches,
    })
  }

  return {
    rootPath: resolvedRoot,
    existingFolders: [...existingFolders].sort((a, b) => a.localeCompare(b)),
    operations,
    unchanged,
    totalScanned: list.length,
  }
}

async function pruneEmptyFolders(rootPath, { dryRun = false } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const removed = []

  async function walk(dir) {
    let entries
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
    let remaining = 0
    for (const entry of entries) {
      if (isIgnoredSystemEntry(entry.name)) {
        remaining += 1
        continue
      }
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const subEmpty = await walk(full)
        if (!subEmpty) remaining += 1
      } else {
        remaining += 1
      }
    }
    if (remaining === 0 && dir !== resolvedRoot) {
      const rel = toPosix(path.relative(resolvedRoot, dir))
      if (!dryRun) await fsp.rmdir(dir).catch(() => {})
      removed.push(rel)
      return true
    }
    return false
  }

  await walk(resolvedRoot)
  return { removed, dryRun }
}

async function applyReorganize(rootPath, operations, { pruneEmpty = true } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const moved = []
  const failed = []

  for (const op of operations || []) {
    try {
      const src = resolveInsideRoot(resolvedRoot, op.relativeFrom || op.from)
      const dst = resolveInsideRoot(resolvedRoot, op.relativeTo || op.to)
      await assertRealPathInsideRoot(resolvedRoot, src.full)
      await assertRealPathInsideRoot(resolvedRoot, dst.full)
      if (src.full === dst.full) continue
      if (!(await fs.pathExists(src.full))) {
        failed.push({ from: src.relative, to: dst.relative, error: 'Source file not found' })
        continue
      }
      await fs.ensureDir(path.dirname(dst.full))
      if (src.full.toLowerCase() === dst.full.toLowerCase()) {
        // Case-only rename on case-insensitive filesystems (FAT32/exFAT/macOS).
        const tmp = `${src.full}.lokal-tmp-${Date.now()}`
        await fs.move(src.full, tmp)
        await fs.move(tmp, dst.full)
      } else {
        if (await fs.pathExists(dst.full)) {
          failed.push({ from: src.relative, to: dst.relative, error: 'Destination already exists' })
          continue
        }
        await fs.move(src.full, dst.full)
      }
      moved.push({ from: src.relative, to: dst.relative })
    } catch (error) {
      failed.push({ from: op.relativeFrom || op.from, to: op.relativeTo || op.to, error: error.message })
    }
  }

  const pruned = pruneEmpty ? (await pruneEmptyFolders(resolvedRoot)).removed : []
  return { moved, failed, pruned }
}

async function createFolder(rootPath, relativeDir) {
  const target = resolveInsideRoot(rootPath, relativeDir)
  await assertRealPathInsideRoot(rootPath, target.full)
  await fs.ensureDir(target.full)
  return { ok: true, relativePath: target.relative, fullPath: target.full }
}

async function renameEntry(rootPath, relativeFrom, relativeTo) {
  const src = resolveInsideRoot(rootPath, relativeFrom)
  const dst = resolveInsideRoot(rootPath, relativeTo)
  await assertRealPathInsideRoot(rootPath, src.full)
  await assertRealPathInsideRoot(rootPath, dst.full)
  if (!(await fs.pathExists(src.full))) throw new Error(`Entry does not exist: ${src.relative}`)
  await fs.ensureDir(path.dirname(dst.full))
  if (src.full.toLowerCase() === dst.full.toLowerCase()) {
    const tmp = `${src.full}.lokal-tmp-${Date.now()}`
    await fs.move(src.full, tmp)
    await fs.move(tmp, dst.full)
  } else {
    if (await fs.pathExists(dst.full)) throw new Error(`Destination already exists: ${dst.relative}`)
    await fs.move(src.full, dst.full)
  }
  return { ok: true, from: src.relative, to: dst.relative }
}

async function deleteEntries(rootPath, relativePaths, { useTrash = true } = {}) {
  const removed = []
  const failed = []
  let trashItem = null
  if (useTrash && process.versions.electron) {
    try { trashItem = require('electron').shell?.trashItem } catch {}
  }

  for (const rel of relativePaths || []) {
    try {
      const target = resolveInsideRoot(rootPath, rel)
      await assertRealPathInsideRoot(rootPath, target.full)
      if (!(await fs.pathExists(target.full))) continue
      if (trashItem) {
        try { await trashItem(target.full) } catch { await fs.remove(target.full) }
      } else {
        await fs.remove(target.full)
      }
      removed.push(target.relative)
    } catch (error) {
      failed.push({ path: rel, error: error.message })
    }
  }
  return { removed, failed }
}

/** Edit embedded audio metadata tags directly on a DAC track via node-taglib-sharp. */
async function editTrackTags(rootPath, relativePath, patch = {}) {
  const target = resolveInsideRoot(rootPath, relativePath)
  await assertRealPathInsideRoot(rootPath, target.full)
  if (!(await fs.pathExists(target.full))) throw new Error(`Track file not found: ${target.relative}`)

  const taglib = require('node-taglib-sharp')
  const file = taglib.File.createFromPath(target.full)
  try {
    const tag = file.tag
    if (patch.title !== undefined) tag.title = String(patch.title || '')
    if (patch.artist !== undefined) {
      const performers = String(patch.artist || '').split(/[,;]/).map(s => s.trim()).filter(Boolean)
      tag.performers = performers.length ? performers : ['']
    }
    if (patch.album !== undefined) tag.album = String(patch.album || '')
    if (patch.albumArtist !== undefined) {
      const aa = String(patch.albumArtist || '').split(/[,;]/).map(s => s.trim()).filter(Boolean)
      tag.albumArtists = aa
    }
    if (patch.genre !== undefined) {
      const genres = String(patch.genre || '').split(/[,;]/).map(s => s.trim()).filter(Boolean)
      tag.genres = genres
    }
    if (patch.year !== undefined) {
      const y = Number(patch.year)
      tag.year = Number.isFinite(y) && y > 0 ? Math.floor(y) : 0
    }
    if (patch.trackNo !== undefined) {
      const n = Number(patch.trackNo)
      tag.track = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    }
    if (patch.discNo !== undefined) {
      const d = Number(patch.discNo)
      tag.disc = Number.isFinite(d) && d > 0 ? Math.floor(d) : 0
    }
    file.save()
  } finally {
    file.dispose()
  }

  return { ok: true, relativePath: target.relative }
}

/**
 * Export a DAC-compatible M3U / M3U8 playlist using relative paths from `playlistDir`
 * so standalone hardware DACs/DAPs resolve every entry regardless of mount point.
 */
async function exportDacPlaylist(rootPath, {
  name,
  tracks = [],
  format = 'm3u8',
  separator = '/',
  playlistDir = 'Playlists',
} = {}) {
  const safeFormat = format === 'm3u' ? 'm3u' : 'm3u8'
  const safeName = sanitizeSegment(name || 'DAC Playlist', 'DAC Playlist')
  const relDir = String(playlistDir || '').trim()
  const targetRel = relDir ? `${toPosix(relDir).replace(/^\/+|\/+$/g, '')}/${safeName}.${safeFormat}` : `${safeName}.${safeFormat}`
  const target = resolveInsideRoot(rootPath, targetRel)
  await assertRealPathInsideRoot(rootPath, target.full)
  await fs.ensureDir(path.dirname(target.full))

  const baseDir = path.dirname(target.full)
  const lines = ['#EXTM3U']
  let count = 0
  for (const item of tracks) {
    const rel = typeof item === 'string' ? item : (item.relativePath || '')
    if (!rel) continue
    const resolvedTrack = resolveInsideRoot(rootPath, rel)
    let entryPath = toPosix(path.relative(baseDir, resolvedTrack.full))
    if (separator === '\\') entryPath = entryPath.replace(/\//g, '\\')
    const dur = Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : -1
    const label = item?.artist && item?.title ? `${item.artist} - ${item.title}` : path.basename(resolvedTrack.full)
    lines.push(`#EXTINF:${dur},${label}`)
    lines.push(entryPath)
    count += 1
  }

  const content = lines.join('\r\n') + '\r\n'
  await fsp.writeFile(target.full, content, 'utf8')
  return { ok: true, relativePath: target.relative, fullPath: target.full, count }
}

/**
 * Plan copying owned local library files onto the DAC using `template`.
 * Strictly refuses virtual `ghost://` or `stream://` paths and skips tracks
 * already present on the DAC.
 */
async function planLocalSyncToDac(rootPath, localTracks, dacTracks = [], template = DEFAULT_TEMPLATE) {
  const resolvedRoot = path.resolve(rootPath)
  const existingKeys = new Set()
  const existingRelPaths = new Set()

  for (const dacTrack of dacTracks || []) {
    const rel = toPosix(dacTrack.relativePath || '')
    if (rel) existingRelPaths.add(rel.toLowerCase())
    const key = `${normalizeKey(primaryArtist(dacTrack.artist))}::${normalizeKey(dacTrack.title)}`
    if (key !== '::') existingKeys.add(key)
  }

  const operations = []
  const skipped = []
  let bytesNeeded = 0

  const orderedLocal = [...(localTracks || [])]
    .map((track, idx) => ({ track, idx, score: placementQualityScore(track) }))
    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
    .map(entry => entry.track)

  for (const track of orderedLocal) {
    const sourcePath = String(track.file_path || track.filePath || '').trim()
    if (!sourcePath || /^(ghost|stream):\/\//.test(sourcePath)) {
      skipped.push({ title: track.title, artist: track.artist, reason: 'Not a local audio file' })
      continue
    }
    const key = `${normalizeKey(primaryArtist(track.artist))}::${normalizeKey(track.title)}`
    if (existingKeys.has(key)) {
      skipped.push({ title: track.title, artist: track.artist, reason: 'Already on DAC' })
      continue
    }
    let stat
    try { stat = await fsp.stat(sourcePath) } catch {
      skipped.push({ title: track.title, artist: track.artist, reason: 'Local file missing on disk' })
      continue
    }
    const ext = path.extname(sourcePath).toLowerCase()
    const targetRel = renderTemplatePath({
      title: track.title,
      artist: track.artist,
      album: track.album,
      albumArtist: track.album_artist || track.albumArtist || track.artist,
      trackNo: track.track_num ?? track.trackNo,
      discNo: track.disc_num ?? track.discNo,
      year: track.year,
      genre: track.genre,
      ext,
    }, template)

    if (existingRelPaths.has(targetRel.toLowerCase())) {
      skipped.push({ title: track.title, artist: track.artist, reason: 'Target path already exists on DAC' })
      continue
    }

    existingKeys.add(key)
    existingRelPaths.add(targetRel.toLowerCase())
    const size = Number(stat.size) || 0
    bytesNeeded += size

    operations.push({
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      sourcePath,
      relativeTo: targetRel,
      targetPath: path.join(resolvedRoot, targetRel),
      size,
    })
  }

  const capacity = await readStorageCapacity(resolvedRoot)
  return {
    rootPath: resolvedRoot,
    template,
    operations,
    skipped,
    bytesNeeded,
    freeBytes: capacity.freeBytes,
    fitsOnDevice: capacity.freeBytes === 0 || bytesNeeded <= capacity.freeBytes,
  }
}

async function applyLocalSyncToDac(rootPath, operations, { onProgress } = {}) {
  const resolvedRoot = path.resolve(rootPath)
  const copied = []
  const failed = []
  let done = 0

  for (const op of operations || []) {
    try {
      const src = String(op.sourcePath || '')
      if (!src || /^(ghost|stream):\/\//.test(src)) throw new Error('Invalid local source path')
      const dst = resolveInsideRoot(resolvedRoot, op.relativeTo || op.targetPath)
      await assertRealPathInsideRoot(resolvedRoot, dst.full)
      await fs.ensureDir(path.dirname(dst.full))
      await fs.copy(src, dst.full, { overwrite: false, errorOnExist: true })
      copied.push({ title: op.title, artist: op.artist, relativeTo: dst.relative })
    } catch (error) {
      failed.push({ title: op.title, artist: op.artist, relativeTo: op.relativeTo, error: error.message })
    }
    done += 1
    if (onProgress) onProgress({ done, total: (operations || []).length })
  }

  return { copied, failed }
}

/**
 * Filter all downloaded local library tracks for syncing onto the DAC:
 * - Deduplicates local copies (keeping the highest-quality copy per artist+title).
 * - Skips tracks already on the DAC at equal or better quality (never copies repeats or worse quality).
 * - Flags tracks where the local library has a strictly better quality copy (e.g. FLAC vs MP3 on DAC).
 */
function selectLocalLibraryForDacSync(localTracks = [], dacTracks = []) {
  const findOnDac = makeDacSongMatcher(dacTracks)
  const localFiles = localTracks.filter(track => {
    const file = String(track.file_path || track.filePath || '').trim()
    return file && !/^(ghost|stream):\/\//.test(file)
  })
  const uniqueTracks = uniqueSyncTracks(localFiles)
  const skippedVirtual = localTracks.length - localFiles.length
  const skippedLocalDup = localFiles.length - uniqueTracks.length

  const eligible = []
  let skippedAlreadyOnDac = 0
  let skippedWorseQuality = 0
  let upgradeCount = 0

  for (const track of uniqueTracks) {
    const onDac = findOnDac(track)
    const score = placementQualityScore(track)
    if (onDac) {
      if (score <= onDac.score) {
        if (score < onDac.score) skippedWorseQuality += 1
        else skippedAlreadyOnDac += 1
        continue
      }
      upgradeCount += 1
      eligible.push({ ...track, isQualityUpgrade: true, replacesDacPath: onDac.relativePath })
    } else {
      eligible.push(track)
    }
  }

  return {
    tracks: eligible,
    stats: {
      totalLocal: (localTracks || []).length,
      eligible: eligible.length,
      upgrades: upgradeCount,
      skippedAlreadyOnDac,
      skippedWorseQuality,
      skippedLocalDup,
      skippedVirtual,
    },
  }
}

module.exports = {
  DAC_AUDIO_EXTS,
  LOSSLESS_EXTS,
  IGNORED_SYSTEM_ENTRIES,
  isIgnoredSystemEntry,
  DEFAULT_TEMPLATE,
  TEMPLATE_PRESETS,
  normalizeKey,
  primaryArtist,
  sanitizeSegment,
  resolveInsideRoot,
  detectMountedDevices,
  scanDacRoot,
  renderTemplatePath,
  planReorganize,
  planSmartSort,
  applyReorganize,
  createFolder,
  renameEntry,
  deleteEntries,
  pruneEmptyFolders,
  editTrackTags,
  exportDacPlaylist,
  planLocalSyncToDac,
  applyLocalSyncToDac,
  selectLocalLibraryForDacSync,
  lowerQualityCopies,
  recordingKey,
  splitAuthors,
  stringSimilarity,
  findFuzzyFolderMatches,
  planSmartPlacement,
  applySmartPlacement,
  stageAudioArchive,
}
