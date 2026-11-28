'use strict'

const fsp = require('node:fs/promises')
const { getDB } = require('./db')
const { getLastDacScan } = require('./dac')
const spotifyOauth = require('../spotify/oauthClient')
const { searchLinks } = require('../quality/stores')

function getSetting(key, fallback = '') {
  try {
    return getDB().prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback
  } catch {
    return fallback
  }
}

function setSetting(key, value) {
  try {
    getDB().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value ?? ''))
  } catch {}
}

function readTokenState() {
  const clientId = getSetting('spotify_oauth_client_id', '').trim()
  const port = Number(getSetting('spotify_oauth_port', '')) || spotifyOauth.DEFAULT_CALLBACK_PORT
  const accessToken = getSetting('spotify_oauth_access_token', '').trim()
  const refreshToken = getSetting('spotify_oauth_refresh_token', '').trim()
  const expiresAt = Number(getSetting('spotify_oauth_expires_at', '0')) || 0
  let profile = null
  try {
    const raw = getSetting('spotify_oauth_profile', '')
    if (raw) profile = JSON.parse(raw)
  } catch {}
  return { clientId, port, accessToken, refreshToken, expiresAt, profile }
}

function saveTokens({ accessToken, refreshToken, expiresAt }) {
  setSetting('spotify_oauth_access_token', accessToken || '')
  if (refreshToken) setSetting('spotify_oauth_refresh_token', refreshToken)
  setSetting('spotify_oauth_expires_at', String(expiresAt || 0))
}

async function getValidAccessToken() {
  const state = readTokenState()
  if (!state.clientId) throw new Error('Enter your Spotify Developer Client ID first.')
  if (!state.accessToken && !state.refreshToken) throw new Error('Not signed in to Spotify.')
  if (state.accessToken && state.expiresAt - 60000 > Date.now()) {
    return state.accessToken
  }
  if (!state.refreshToken) throw new Error('Spotify session expired. Please sign in again.')
  const refreshed = await spotifyOauth.refreshAccessToken({
    clientId: state.clientId,
    refreshToken: state.refreshToken,
  })
  saveTokens(refreshed)
  return refreshed.accessToken
}

async function withValidToken(work) {
  const token = await getValidAccessToken()
  try {
    return await work(token)
  } catch (err) {
    if (err?.status === 401) {
      const state = readTokenState()
      if (state.refreshToken && state.clientId) {
        const refreshed = await spotifyOauth.refreshAccessToken({
          clientId: state.clientId,
          refreshToken: state.refreshToken,
        })
        saveTokens(refreshed)
        return await work(refreshed.accessToken)
      }
    }
    throw err
  }
}

function loadOwnedLocalTracks() {
  try {
    return getDB().prepare(
      "SELECT id, file_path, title, artist, album, album_artist, track_num, year, genre, bitrate FROM tracks WHERE file_path NOT LIKE 'ghost://%' AND file_path NOT LIKE 'stream://%'"
    ).all()
  } catch {
    return []
  }
}

function registerSpotifyOauthHandlers(ipcMain, { getWindow } = {}) {
  let activeAuth = null

  const status = () => {
    const s = readTokenState()
    return {
      connected: Boolean(s.refreshToken || (s.accessToken && s.expiresAt > Date.now())),
      clientId: s.clientId,
      port: s.port,
      redirectUri: spotifyOauth.redirectUriFor(s.port),
      profile: s.profile,
    }
  }

  ipcMain.handle('spotifyOauth:status', () => status())

  ipcMain.handle('spotifyOauth:saveConfig', (_, { clientId, port } = {}) => {
    if (typeof clientId === 'string') setSetting('spotify_oauth_client_id', clientId.trim())
    if (port !== undefined) {
      const p = Number(port)
      if (Number.isFinite(p) && p > 1024 && p < 65535) setSetting('spotify_oauth_port', String(Math.floor(p)))
    }
    return status()
  })

  ipcMain.handle('spotifyOauth:connect', async (_, { clientId, port } = {}) => {
    if (typeof clientId === 'string' && clientId.trim()) setSetting('spotify_oauth_client_id', clientId.trim())
    if (port !== undefined) {
      const p = Number(port)
      if (Number.isFinite(p) && p > 1024 && p < 65535) setSetting('spotify_oauth_port', String(Math.floor(p)))
    }
    const state = readTokenState()
    if (!state.clientId) return { error: 'Enter your Spotify Developer Client ID first.' }

    if (activeAuth) {
      activeAuth.cancel()
      activeAuth = null
    }

    const pkce = spotifyOauth.createPkcePair()
    const redirectUri = spotifyOauth.redirectUriFor(state.port)
    const authUrl = spotifyOauth.buildAuthorizeUrl({
      clientId: state.clientId,
      redirectUri,
      challenge: pkce.challenge,
      state: pkce.state,
    })

    const listener = spotifyOauth.waitForLoopbackCallback({
      port: state.port,
      expectedState: pkce.state,
    })
    activeAuth = listener

    try {
      const { shell } = require('electron')
      await shell.openExternal(authUrl)
      const { code } = await listener.promise
      const tokens = await spotifyOauth.exchangeAuthCode({
        clientId: state.clientId,
        code,
        verifier: pkce.verifier,
        redirectUri,
      })
      saveTokens(tokens)
      const profile = await spotifyOauth.fetchProfile(tokens.accessToken).catch(() => null)
      if (profile) setSetting('spotify_oauth_profile', JSON.stringify(profile))
      return { ok: true, ...status() }
    } catch (error) {
      return { error: error.message }
    } finally {
      if (activeAuth === listener) activeAuth = null
    }
  })

  ipcMain.handle('spotifyOauth:cancelConnect', () => {
    if (activeAuth) {
      activeAuth.cancel()
      activeAuth = null
    }
    return { ok: true }
  })

  ipcMain.handle('spotifyOauth:disconnect', () => {
    if (activeAuth) { activeAuth.cancel(); activeAuth = null }
    setSetting('spotify_oauth_access_token', '')
    setSetting('spotify_oauth_refresh_token', '')
    setSetting('spotify_oauth_expires_at', '0')
    setSetting('spotify_oauth_profile', '')
    return status()
  })

  ipcMain.handle('spotifyOauth:likedSongs', async (_, { maxTracks = 5000 } = {}) => {
    try {
      const win = getWindow?.()
      const data = await withValidToken(token => spotifyOauth.fetchLikedSongs(token, {
        maxTracks,
        onProgress: (p) => {
          if (win && !win.isDestroyed()) win.webContents.send('spotifyOauth:progress', p)
        },
      }))
      const dacTracks = getLastDacScan()?.tracks || []
      const matched = spotifyOauth.matchSpotifyTracks(data.tracks, loadOwnedLocalTracks(), dacTracks)
      return { ...matched, total: data.total }
    } catch (error) {
      return { tracks: [], stats: { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 }, error: error.message }
    }
  })

  ipcMain.handle('spotifyOauth:playlists', async () => {
    try {
      const playlists = await withValidToken(token => spotifyOauth.fetchPlaylists(token))
      return { playlists }
    } catch (error) {
      return { playlists: [], error: error.message }
    }
  })

  ipcMain.handle('spotifyOauth:playlistTracks', async (_, playlistId) => {
    try {
      const data = await withValidToken(token => spotifyOauth.fetchPlaylistTracks(token, playlistId))
      const dacTracks = getLastDacScan()?.tracks || []
      const matched = spotifyOauth.matchSpotifyTracks(data.tracks, loadOwnedLocalTracks(), dacTracks)
      return { ...matched, playlistId: data.playlistId, total: data.total }
    } catch (error) {
      return { tracks: [], stats: { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 }, error: error.message }
    }
  })

  ipcMain.handle('spotifyOauth:savedAlbums', async () => {
    try {
      const albums = await withValidToken(token => spotifyOauth.fetchSavedAlbums(token))
      return { albums }
    } catch (error) {
      return { albums: [], error: error.message }
    }
  })

  ipcMain.handle('spotifyOauth:search', async (_, query) => {
    try {
      const tracks = await withValidToken(token => spotifyOauth.searchTracks(token, query))
      const dacTracks = getLastDacScan()?.tracks || []
      return spotifyOauth.matchSpotifyTracks(tracks, loadOwnedLocalTracks(), dacTracks)
    } catch (error) {
      return { tracks: [], stats: { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 }, error: error.message }
    }
  })

  ipcMain.handle('spotifyOauth:rematch', async (_, tracks = []) => {
    const dacTracks = getLastDacScan()?.tracks || []
    return spotifyOauth.matchSpotifyTracks(tracks, loadOwnedLocalTracks(), dacTracks)
  })

  ipcMain.handle('spotifyOauth:buyLinks', (_, { artist, title } = {}) => {
    return { links: searchLinks({ artist, title }) }
  })

  ipcMain.handle('spotifyOauth:exportList', async (_, { tracks = [], format = 'json', suggestedName = 'spotify-tracks' } = {}) => {
    try {
      const { dialog } = require('electron')
      const ext = format === 'csv' ? 'csv' : 'json'
      const win = getWindow?.()
      const res = await dialog.showSaveDialog(win || undefined, {
        title: `Export Spotify tracks (${ext.toUpperCase()})`,
        defaultPath: `${suggestedName}.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      })
      if (res.canceled || !res.filePath) return { canceled: true }
      const content = ext === 'csv' ? spotifyOauth.exportTracksCsv(tracks) : spotifyOauth.exportTracksJson(tracks)
      await fsp.writeFile(res.filePath, content, 'utf8')
      return { ok: true, filePath: res.filePath, count: tracks.length }
    } catch (error) {
      return { error: error.message }
    }
  })
}

module.exports = { registerSpotifyOauthHandlers }
