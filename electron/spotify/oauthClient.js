'use strict'

// Official Spotify Web API OAuth 2.0 + PKCE client, modeled on Spotifast's
// lightweight loopback flow (http://127.0.0.1:8989/login):
//  - Zero hidden Chromium window (saves ~200 MB RAM vs cookie scraping).
//  - No client secret required (PKCE S256).
//  - Strictly read-only library scopes for browsing Liked Songs, Playlists,
//    Saved Albums, and official Spotify catalog search.
//  - Cross-matches Spotify tracks against Lokal's local library AND DAC storage.
//  - Handles HTTP 429 Retry-After backoff cleanly.

const crypto = require('node:crypto')
const http = require('node:http')
const { normalizeKey, primaryArtist, splitAuthors, stringSimilarity } = require('../dac/manager')

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize'
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token'
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1'

const DEFAULT_CALLBACK_PORT = 8989
const DEFAULT_CALLBACK_PATH = '/login'
const OAUTH_SCOPES = [
  'user-library-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-read-private',
].join(' ')

function redirectUriFor(port = DEFAULT_CALLBACK_PORT) {
  const safePort = Number(port) > 1024 && Number(port) < 65535 ? Math.floor(Number(port)) : DEFAULT_CALLBACK_PORT
  return `http://127.0.0.1:${safePort}${DEFAULT_CALLBACK_PATH}`
}

function base64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function createPkcePair() {
  const verifier = base64Url(crypto.randomBytes(64))
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest())
  const state = base64Url(crypto.randomBytes(16))
  return { verifier, challenge, state }
}

function buildAuthorizeUrl({ clientId, redirectUri, challenge, state, scopes = OAUTH_SCOPES }) {
  const params = new URLSearchParams({
    client_id: String(clientId || '').trim(),
    response_type: 'code',
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
    scope: scopes,
  })
  return `${SPOTIFY_AUTH_URL}?${params.toString()}`
}

async function exchangeAuthCode({ clientId, code, verifier, redirectUri, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: String(clientId || '').trim(),
    code: String(code || ''),
    redirect_uri: redirectUri,
    code_verifier: verifier,
  })
  const res = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Spotify token exchange failed (HTTP ${res.status})`)
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in) || 3600) * 1000,
    scope: json.scope || OAUTH_SCOPES,
  }
}

async function refreshAccessToken({ clientId, refreshToken, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: String(clientId || '').trim(),
    refresh_token: String(refreshToken || ''),
  })
  const res = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Spotify token refresh failed (HTTP ${res.status})`)
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in) || 3600) * 1000,
    scope: json.scope || OAUTH_SCOPES,
  }
}

/**
 * Start a one-shot loopback HTTP server on 127.0.0.1:<port>/login to capture
 * Spotify's OAuth PKCE authorization code cleanly.
 */
function waitForLoopbackCallback({ port = DEFAULT_CALLBACK_PORT, expectedState, timeoutMs = 180000 }) {
  const safePort = Number(port) > 1024 && Number(port) < 65535 ? Math.floor(Number(port)) : DEFAULT_CALLBACK_PORT
  let server
  let timer
  let settled = false

  const cleanup = () => {
    clearTimeout(timer)
    try { server?.close() } catch {}
  }

  const promise = new Promise((resolve, reject) => {
    const finish = (err, value) => {
      if (settled) return
      settled = true
      cleanup()
      if (err) reject(err)
      else resolve(value)
    }

    server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url || '/', `http://127.0.0.1:${safePort}`)
        if (parsed.pathname !== DEFAULT_CALLBACK_PATH) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not found')
          return
        }
        const error = parsed.searchParams.get('error')
        const state = parsed.searchParams.get('state')
        const code = parsed.searchParams.get('code')

        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<!doctype html><body style="font-family:sans-serif;background:#0a0a0a;color:#e8e8e8;padding:32px"><h2>Spotify sign-in cancelled</h2><p>You can close this tab and return to Lokal.</p></body>')
          finish(new Error(`Spotify authorization denied: ${error}`))
          return
        }
        if (!code || (expectedState && state !== expectedState)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<!doctype html><body style="font-family:sans-serif;background:#0a0a0a;color:#e8e8e8;padding:32px"><h2>Invalid Spotify callback</h2><p>State mismatch or missing authorization code.</p></body>')
          finish(new Error('Invalid Spotify OAuth callback (state mismatch).'))
          return
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><body style="font-family:sans-serif;background:#0a0a0a;color:#e8e8e8;padding:32px"><h2>Connected to Lokal</h2><p>Spotify sign-in succeeded. You can close this tab and return to Lokal.</p></body>')
        finish(null, { code, state })
      } catch (err) {
        finish(err)
      }
    })

    server.on('error', (err) => {
      finish(new Error(`Could not start OAuth callback listener on 127.0.0.1:${safePort}: ${err.message}`))
    })

    server.listen(safePort, '127.0.0.1', () => {
      timer = setTimeout(() => {
        finish(new Error('Spotify sign-in timed out. Please try again.'))
      }, timeoutMs)
    })
  })

  return {
    promise,
    cancel: () => {
      if (!settled) {
        settled = true
        cleanup()
      }
    },
  }
}

async function spotifyApiGet(endpoint, accessToken, { fetchImpl = fetch, maxRetries = 3 } = {}) {
  const url = endpoint.startsWith('http') ? endpoint : `${SPOTIFY_API_BASE}${endpoint}`
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })
    if (res.status === 429 && attempt < maxRetries) {
      const retryAfterSec = Math.min(15, Math.max(1, Number(res.headers.get('retry-after')) || (attempt + 1)))
      await new Promise(r => setTimeout(r, retryAfterSec * 1000))
      continue
    }
    if (res.status === 401) {
      const err = new Error('Spotify access token expired.')
      err.status = 401
      throw err
    }
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      const msg = json?.error?.message || `Spotify Web API error (HTTP ${res.status})`
      const err = new Error(msg)
      err.status = res.status
      throw err
    }
    return json
  }
  throw new Error('Spotify Web API rate limit exceeded. Try again shortly.')
}

function normalizeSpotifyTrack(rawTrack, extra = {}) {
  if (!rawTrack || rawTrack.type === 'episode' || rawTrack.is_local) return null
  const title = String(rawTrack.name || '').trim()
  const artists = (rawTrack.artists || []).map(a => String(a?.name || '').trim()).filter(Boolean)
  if (!title || !artists.length) return null
  const images = rawTrack.album?.images || []
  const artwork = images[images.length - 1]?.url || images[0]?.url || ''
  return {
    id: String(rawTrack.id || `${title}:${artists[0]}`),
    uri: String(rawTrack.uri || ''),
    title,
    artist: artists.join(', '),
    artists,
    album: String(rawTrack.album?.name || '').trim(),
    trackNo: Number(rawTrack.track_number) || null,
    discNo: Number(rawTrack.disc_number) || null,
    year: Number(String(rawTrack.album?.release_date || '').slice(0, 4)) || null,
    duration: Number(rawTrack.duration_ms) > 0 ? Number(rawTrack.duration_ms) / 1000 : 0,
    isrc: String(rawTrack.external_ids?.isrc || '').toUpperCase() || null,
    explicit: Boolean(rawTrack.explicit),
    artwork,
    spotifyUrl: rawTrack.external_urls?.spotify || (rawTrack.id ? `https://open.spotify.com/track/${rawTrack.id}` : ''),
    addedAt: extra.addedAt || null,
  }
}

async function fetchProfile(accessToken, opts) {
  const me = await spotifyApiGet('/me', accessToken, opts)
  return {
    id: String(me.id || ''),
    displayName: String(me.display_name || me.id || 'Spotify User'),
    product: String(me.product || ''),
    country: String(me.country || ''),
    avatar: me.images?.[0]?.url || '',
  }
}

async function fetchLikedSongs(accessToken, { maxTracks = 5000, fetchImpl = fetch, onProgress } = {}) {
  const tracks = []
  let nextUrl = '/me/tracks?limit=50'
  let total = null
  while (nextUrl && tracks.length < maxTracks) {
    const page = await spotifyApiGet(nextUrl, accessToken, { fetchImpl })
    if (total == null && Number.isFinite(Number(page?.total))) total = Number(page.total)
    for (const item of page?.items || []) {
      const normalized = normalizeSpotifyTrack(item?.track, { addedAt: item?.added_at || null })
      if (normalized) tracks.push(normalized)
    }
    if (onProgress) onProgress({ loaded: tracks.length, total: total || tracks.length })
    nextUrl = page?.next || null
  }
  return { tracks: tracks.slice(0, maxTracks), total: total ?? tracks.length }
}

async function fetchPlaylists(accessToken, { maxPlaylists = 500, fetchImpl = fetch } = {}) {
  const playlists = []
  let nextUrl = '/me/playlists?limit=50'
  while (nextUrl && playlists.length < maxPlaylists) {
    const page = await spotifyApiGet(nextUrl, accessToken, { fetchImpl })
    for (const pl of page?.items || []) {
      if (!pl?.id) continue
      playlists.push({
        id: String(pl.id),
        uri: String(pl.uri || `spotify:playlist:${pl.id}`),
        name: String(pl.name || 'Untitled Playlist'),
        owner: String(pl.owner?.display_name || pl.owner?.id || ''),
        total: Number(pl.items?.total ?? pl.tracks?.total) || 0,
        thumbnail: pl.images?.[0]?.url || '',
        public: Boolean(pl.public),
      })
    }
    nextUrl = page?.next || null
  }
  return playlists
}

async function fetchPlaylistEmbedFallback(cleanId, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`https://open.spotify.com/embed/playlist/${encodeURIComponent(cleanId)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' },
  })
  if (!res.ok) return null
  const html = await res.text()
  const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i)
  if (!match) return null
  let data
  try { data = JSON.parse(match[1]) } catch { return null }
  const entity = data?.props?.pageProps?.state?.data?.entity
  const list = Array.isArray(entity?.trackList) ? entity.trackList : []
  if (!list.length) return null
  const tracks = []
  for (const row of list) {
    const uri = String(row?.uri || '')
    const idMatch = uri.match(/^spotify:track:([A-Za-z0-9]+)$/)
    const title = String(row?.title || '').trim()
    const subtitle = String(row?.subtitle || '').replace(/\u00a0/g, ' ').trim()
    if (!title || !subtitle) continue
    const artists = subtitle.split(/\s*,\s*/).filter(Boolean)
    tracks.push({
      id: idMatch ? idMatch[1] : `${title}:${artists[0]}`,
      uri,
      title,
      artist: artists.join(', '),
      artists,
      album: '',
      trackNo: null,
      discNo: null,
      year: null,
      duration: Number(row?.duration) > 0 ? Number(row.duration) / 1000 : 0,
      isrc: null,
      explicit: Boolean(row?.isExplicit),
      // Never reuse the playlist cover for tracks; per-track art is resolved below via oEmbed.
      artwork: String(row?.coverArt?.extractedColors ? '' : (row?.coverArt?.sources?.[0]?.url || row?.albumArt || '')),
      spotifyUrl: idMatch ? `https://open.spotify.com/track/${idMatch[1]}` : '',
      addedAt: null,
    })
  }
  if (!tracks.length) return null
  await enrichTrackArtwork(tracks, { fetchImpl })
  return { playlistId: cleanId, tracks, total: tracks.length }
}

/** Fill missing per-track cover art through Spotify's public oEmbed endpoint (no auth needed). */
async function enrichTrackArtwork(tracks, { fetchImpl = fetch, concurrency = 8, max = 300 } = {}) {
  const todo = tracks.filter(t => !t.artwork && /^spotify:track:/.test(t.uri || '')).slice(0, max)
  let cursor = 0
  const worker = async () => {
    while (cursor < todo.length) {
      const t = todo[cursor++]
      try {
        const res = await fetchImpl(`https://open.spotify.com/oembed?url=${encodeURIComponent(t.uri)}`, { headers: { Accept: 'application/json' } })
        if (!res.ok) continue
        const json = await res.json()
        if (json?.thumbnail_url) t.artwork = json.thumbnail_url
      } catch {}
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker))
}

async function fetchPlaylistPages(initialUrl, accessToken, { maxTracks = 5000, fetchImpl = fetch } = {}) {
  const tracks = []
  let nextUrl = initialUrl
  let total = null
  while (nextUrl && tracks.length < maxTracks) {
    const page = await spotifyApiGet(nextUrl, accessToken, { fetchImpl })
    if (total == null && Number.isFinite(Number(page?.total))) total = Number(page.total)
    for (const entry of page?.items || []) {
      const raw = entry?.item || entry?.track || null
      const normalized = normalizeSpotifyTrack(raw, { addedAt: entry?.added_at || null })
      if (normalized) tracks.push(normalized)
    }
    nextUrl = page?.next || null
  }
  const sliced = tracks.slice(0, maxTracks)
  await enrichTrackArtwork(sliced, { fetchImpl: fetchImpl === fetch ? fetch : null }).catch(() => {})
  return { tracks: sliced, total: total ?? tracks.length }
}

async function fetchPlaylistTracks(accessToken, playlistId, { maxTracks = 5000, fetchImpl = fetch } = {}) {
  const cleanId = String(playlistId || '').replace(/^spotify:playlist:/, '').trim()
  if (!/^[A-Za-z0-9]{22}$/.test(cleanId)) throw new Error('Invalid Spotify playlist ID.')
  const itemsUrl = `/playlists/${encodeURIComponent(cleanId)}/items?limit=100`
  const legacyUrl = `/playlists/${encodeURIComponent(cleanId)}/tracks?limit=100`
  try {
    const res = await fetchPlaylistPages(itemsUrl, accessToken, { maxTracks, fetchImpl })
    return { playlistId: cleanId, ...res }
  } catch (itemsErr) {
    // Fall back to legacy /tracks endpoint (for older tokens/mocks), then public embed page if Spotify Dev Mode returns 403
    try {
      const res = await fetchPlaylistPages(legacyUrl, accessToken, { maxTracks, fetchImpl })
      return { playlistId: cleanId, ...res }
    } catch (legacyErr) {
      if (itemsErr?.status === 403 || legacyErr?.status === 403) {
        const embed = await fetchPlaylistEmbedFallback(cleanId, { fetchImpl }).catch(() => null)
        if (embed) return embed
      }
      throw itemsErr
    }
  }
}

async function fetchSavedAlbums(accessToken, { maxAlbums = 500, fetchImpl = fetch } = {}) {
  const albums = []
  let nextUrl = '/me/albums?limit=50'
  while (nextUrl && albums.length < maxAlbums) {
    const page = await spotifyApiGet(nextUrl, accessToken, { fetchImpl })
    for (const item of page?.items || []) {
      const album = item?.album
      if (!album?.id) continue
      albums.push({
        id: String(album.id),
        name: String(album.name || ''),
        artist: (album.artists || []).map(a => a?.name).filter(Boolean).join(', '),
        year: Number(String(album.release_date || '').slice(0, 4)) || null,
        totalTracks: Number(album.total_tracks) || 0,
        thumbnail: album.images?.[0]?.url || '',
        tracks: (album.tracks?.items || []).map(tr => normalizeSpotifyTrack({
          ...tr,
          album: { name: album.name, images: album.images, release_date: album.release_date },
        })).filter(Boolean),
      })
    }
    nextUrl = page?.next || null
  }
  return albums
}

async function searchTracks(accessToken, query, { limit = 10, fetchImpl = fetch } = {}) {
  const q = String(query || '').trim()
  if (!q) return []
  // Spotify Web API (Feb 2026 Dev Mode) caps search limit to 10; higher values return 400 Invalid limit.
  const count = Math.max(1, Math.min(10, Number(limit) || 10))
  const page = await spotifyApiGet(`/search?type=track&limit=${count}&q=${encodeURIComponent(q)}`, accessToken, { fetchImpl })
  return (page?.tracks?.items || []).map(tr => normalizeSpotifyTrack(tr)).filter(Boolean)
}

/**
 * Cross-match Spotify tracks against Lokal's local SQLite library and the
 * currently scanned DAC storage using exact + fuzzy matching (handles
 * filename-only tracks, multi-artist splits, case differences, and remaster tags).
 * Also distinguishes Lossless vs Lossy files already on the DAC so users can
 * spot lossy copies that are candidates for lossless upgrades.
 */
function matchSpotifyTracks(spotifyTracks, localTracks = [], dacTracks = []) {
  const extractMeta = (item) => {
    const titleKey = normalizeKey(item.title)
    const rawArtists = splitAuthors(item.artist)
    const artistKeys = [...new Set([normalizeKey(primaryArtist(item.artist)), ...rawArtists.map(normalizeKey)].filter(Boolean))]
    // Also extract filename stem & folder hints for loosely tagged DAC files
    const rel = String(item.relativePath || item.file_path || item.filePath || '')
    const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
    const fileStem = normalizeKey((parts[parts.length - 1] || '').replace(/\.[^.]+$/, '').replace(/^\d{1,3}\s*[-._)\s]+/, ''))
    const folderHint = normalizeKey(parts.slice(0, -1).join(' '))
    return { item, titleKey, artistKeys, fileStem, folderHint }
  }

  const buildIndex = (items) => {
    const entries = (items || []).map(extractMeta).filter(e => e.titleKey || e.fileStem)
    const exact = new Map()
    const byTitle = new Map()
    for (const entry of entries) {
      for (const aKey of entry.artistKeys.length ? entry.artistKeys : ['']) {
        const pairKey = `${aKey}::${entry.titleKey}`
        if (!exact.has(pairKey)) exact.set(pairKey, entry.item)
      }
      if (entry.titleKey) {
        if (!byTitle.has(entry.titleKey)) byTitle.set(entry.titleKey, [])
        byTitle.get(entry.titleKey).push(entry)
      }
    }
    return { entries, exact, byTitle }
  }

  const artistOverlaps = (wantArtists, entry) => {
    if (!wantArtists.length) return true
    for (const wa of wantArtists) {
      for (const ea of entry.artistKeys) {
        if (!ea || ea === 'unknown artist') continue
        if (ea === wa || ea.includes(wa) || wa.includes(ea) || stringSimilarity(ea, wa) >= 0.8) return true
      }
      if (entry.folderHint && (entry.folderHint.includes(wa) || stringSimilarity(entry.folderHint, wa) >= 0.8)) return true
      if (entry.fileStem && entry.fileStem.includes(wa)) return true
    }
    return false
  }

  const lookup = (index, track) => {
    const titleKey = normalizeKey(track.title)
    if (!titleKey) return null
    const wantArtists = [...new Set([
      normalizeKey(primaryArtist(track.artist)),
      ...splitAuthors(track.artist).map(normalizeKey),
    ].filter(Boolean))]

    // 1. Exact normalized artist + title match
    for (const wa of wantArtists) {
      const direct = index.exact.get(`${wa}::${titleKey}`)
      if (direct) return { item: direct, confidence: 'exact' }
    }

    // 2. Exact title match with overlapping artist / folder / filename hint
    for (const entry of index.byTitle.get(titleKey) || []) {
      if (artistOverlaps(wantArtists, entry)) return { item: entry.item, confidence: 'exact' }
      // If DAC file has missing artist tag ("Unknown Artist"), exact title + close duration counts as fuzzy match
      const unknownArtist = !entry.artistKeys.length || entry.artistKeys.every(k => k === 'unknown artist')
      if (unknownArtist && (!track.duration || !entry.item.duration || Math.abs(track.duration - entry.item.duration) <= 8)) {
        return { item: entry.item, confidence: 'fuzzy' }
      }
    }

    // 3. Fuzzy title + artist/filename match (catches slightly different editions, punctuation, or filename-only files)
    let best = null
    let bestScore = 0
    for (const entry of index.entries) {
      const tSim = Math.max(
        stringSimilarity(entry.titleKey, titleKey),
        entry.fileStem && entry.fileStem.includes(titleKey) ? 0.86 : 0,
      )
      if (tSim < 0.82) continue
      const aMatch = artistOverlaps(wantArtists, entry)
      const durClose = track.duration && entry.item.duration && Math.abs(track.duration - entry.item.duration) <= 6
      if (!aMatch && !(tSim >= 0.92 && durClose)) continue
      const score = tSim + (aMatch ? 0.15 : 0) + (entry.item.lossless ? 0.02 : 0)
      if (score > bestScore) {
        bestScore = score
        best = entry.item
      }
    }
    return best ? { item: best, confidence: 'fuzzy' } : null
  }

  // Only genuine local files on disk (never ghost:// or stream://) count as owned local tracks.
  const ownedLocal = (localTracks || []).filter(t => {
    const fp = String(t.file_path || t.filePath || '')
    return fp && !/^(ghost|stream):\/\//.test(fp)
  })

  const dacIndex = buildIndex(dacTracks)
  const localIndex = buildIndex(ownedLocal)

  let onDacCount = 0
  let onDacLosslessCount = 0
  let onDacLossyCount = 0
  let inLocalOnlyCount = 0
  let missingCount = 0

  const matched = (spotifyTracks || []).map((track) => {
    const dacHit = lookup(dacIndex, track)
    const localHit = lookup(localIndex, track)
    const dacMatch = dacHit?.item || null
    const localMatch = localHit?.item || null
    let status = 'missing'
    if (dacMatch) {
      status = 'on_dac'
      onDacCount += 1
      if (dacMatch.lossless || dacMatch.qualityTier === 'hires' || dacMatch.qualityTier === 'lossless') {
        onDacLosslessCount += 1
      } else {
        onDacLossyCount += 1
      }
    } else if (localMatch) {
      status = 'in_local'
      inLocalOnlyCount += 1
    } else {
      missingCount += 1
    }
    return {
      ...track,
      matchStatus: status,
      dacIsLossy: Boolean(dacMatch && !dacMatch.lossless && dacMatch.qualityTier !== 'hires' && dacMatch.qualityTier !== 'lossless'),
      matchConfidence: dacHit?.confidence || localHit?.confidence || null,
      dacMatch: dacMatch ? {
        relativePath: dacMatch.relativePath,
        qualityLabel: dacMatch.qualityLabel,
        qualityTier: dacMatch.qualityTier,
        lossless: Boolean(dacMatch.lossless),
        size: dacMatch.size,
      } : null,
      localMatch: localMatch ? {
        id: localMatch.id,
        file_path: localMatch.file_path || localMatch.filePath,
        title: localMatch.title,
        artist: localMatch.artist,
        album: localMatch.album,
        track_num: localMatch.track_num,
        year: localMatch.year,
        genre: localMatch.genre,
        bitrate: localMatch.bitrate,
      } : null,
    }
  })

  return {
    tracks: matched,
    stats: {
      total: matched.length,
      onDac: onDacCount,
      onDacLossless: onDacLosslessCount,
      onDacLossy: onDacLossyCount,
      inLocalOnly: inLocalOnlyCount,
      missing: missingCount,
    },
  }
}

function csvEscape(value) {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function exportTracksCsv(tracks) {
  const headers = ['Title', 'Artist', 'Album', 'Year', 'DurationSec', 'ISRC', 'Status', 'DACPath', 'LocalPath', 'SpotifyURL']
  const rows = (tracks || []).map(t => [
    t.title,
    t.artist,
    t.album,
    t.year || '',
    t.duration ? Math.round(t.duration) : '',
    t.isrc || '',
    t.matchStatus || '',
    t.dacMatch?.relativePath || '',
    t.localMatch?.file_path || '',
    t.spotifyUrl || '',
  ].map(csvEscape).join(','))
  return [headers.join(','), ...rows].join('\r\n') + '\r\n'
}

function exportTracksJson(tracks) {
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    count: (tracks || []).length,
    tracks: tracks || [],
  }, null, 2)
}

module.exports = {
  DEFAULT_CALLBACK_PORT,
  DEFAULT_CALLBACK_PATH,
  OAUTH_SCOPES,
  redirectUriFor,
  createPkcePair,
  buildAuthorizeUrl,
  exchangeAuthCode,
  refreshAccessToken,
  waitForLoopbackCallback,
  spotifyApiGet,
  normalizeSpotifyTrack,
  fetchProfile,
  fetchLikedSongs,
  fetchPlaylists,
  fetchPlaylistTracks,
  fetchSavedAlbums,
  searchTracks,
  matchSpotifyTracks,
  exportTracksCsv,
  exportTracksJson,
}
