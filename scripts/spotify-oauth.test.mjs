import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import net from 'node:net'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_CALLBACK_PORT,
  OAUTH_SCOPES,
  redirectUriFor,
  createPkcePair,
  buildAuthorizeUrl,
  exchangeAuthCode,
  refreshAccessToken,
  waitForLoopbackCallback,
  fetchLikedSongs,
  fetchPlaylists,
  fetchPlaylistTracks,
  searchTracks,
  matchSpotifyTracks,
  exportTracksCsv,
  exportTracksJson,
} = require('../electron/spotify/oauthClient.js')

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function makeMockResponse(body, { status = 200, headers = {} } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => headerMap.get(String(name).toLowerCase()) ?? null,
    },
    async json() {
      return body
    },
  }
}

test('createPkcePair and buildAuthorizeUrl produce valid S256 PKCE challenge, loopback redirect URI, and read-only scopes', () => {
  const { verifier, challenge, state } = createPkcePair()

  assert.ok(verifier.length >= 43)
  assert.ok(state.length >= 16)
  assert.equal(/[+/=]/.test(verifier), false)
  assert.equal(/[+/=]/.test(challenge), false)
  assert.equal(/[+/=]/.test(state), false)

  // Independently verify S256 challenge = base64url(SHA256(verifier))
  const expectedChallenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  assert.equal(challenge, expectedChallenge)

  const redirectUri = redirectUriFor()
  assert.equal(redirectUri, `http://127.0.0.1:${DEFAULT_CALLBACK_PORT}/login`)
  assert.equal(redirectUri, 'http://127.0.0.1:8989/login')
  assert.equal(redirectUriFor(12345), 'http://127.0.0.1:12345/login')
  assert.equal(redirectUriFor(80), 'http://127.0.0.1:8989/login')

  const authUrl = buildAuthorizeUrl({
    clientId: 'my-spotify-client-id',
    redirectUri,
    challenge,
    state,
  })
  const parsed = new URL(authUrl)
  assert.equal(parsed.origin, 'https://accounts.spotify.com')
  assert.equal(parsed.pathname, '/authorize')
  assert.equal(parsed.searchParams.get('client_id'), 'my-spotify-client-id')
  assert.equal(parsed.searchParams.get('response_type'), 'code')
  assert.equal(parsed.searchParams.get('redirect_uri'), 'http://127.0.0.1:8989/login')
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(parsed.searchParams.get('code_challenge'), challenge)
  assert.equal(parsed.searchParams.get('state'), state)

  // Strictly read-only scopes
  const scopeList = parsed.searchParams.get('scope').split(' ').filter(Boolean)
  assert.deepEqual(scopeList, OAUTH_SCOPES.split(' '))
  for (const scope of scopeList) {
    assert.ok(scope.includes('read'), `Expected read-only scope, got: ${scope}`)
    assert.equal(scope.includes('modify'), false)
    assert.equal(scope.includes('write'), false)
  }
})

test('waitForLoopbackCallback resolves on matching state and rejects on state mismatch or error', async () => {
  // 1. Success path (also verifies non-/login path returns 404 without terminating listener)
  const portOk = await getFreePort()
  const okWaiter = waitForLoopbackCallback({ port: portOk, expectedState: 'good-state-123', timeoutMs: 5000 })

  const notFoundRes = await fetch(`http://127.0.0.1:${portOk}/favicon.ico`)
  assert.equal(notFoundRes.status, 404)

  const okRes = await fetch(`http://127.0.0.1:${portOk}/login?code=abc&state=good-state-123`)
  assert.equal(okRes.status, 200)
  const okHtml = await okRes.text()
  assert.match(okHtml, /Connected to Lokal/)

  const result = await okWaiter.promise
  assert.deepEqual(result, { code: 'abc', state: 'good-state-123' })

  // 2. State mismatch rejection
  const portBad = await getFreePort()
  const badWaiter = waitForLoopbackCallback({ port: portBad, expectedState: 'expected-xyz', timeoutMs: 5000 })
  // Attach rejection expectation before triggering request to avoid unhandledRejection
  const badPromise = assert.rejects(badWaiter.promise, /state mismatch/i)

  const badRes = await fetch(`http://127.0.0.1:${portBad}/login?code=abc&state=tampered-state`)
  assert.equal(badRes.status, 400)
  await badRes.text()
  await badPromise

  // 3. Explicit OAuth error param rejection
  const portErr = await getFreePort()
  const errWaiter = waitForLoopbackCallback({ port: portErr, expectedState: 'st', timeoutMs: 5000 })
  const errPromise = assert.rejects(errWaiter.promise, /access_denied/i)

  const errRes = await fetch(`http://127.0.0.1:${portErr}/login?error=access_denied`)
  assert.equal(errRes.status, 400)
  await errRes.text()
  await errPromise
})

test('exchangeAuthCode and refreshAccessToken send proper form-encoded requests and parse tokens', async () => {
  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url, init })
    const params = new URLSearchParams(init.body)
    if (params.get('grant_type') === 'authorization_code') {
      return makeMockResponse({
        access_token: 'acc-token-1',
        refresh_token: 'ref-token-1',
        expires_in: 3600,
        scope: OAUTH_SCOPES,
      })
    }
    if (params.get('grant_type') === 'refresh_token') {
      // Omit refresh_token to verify fallback to existing refreshToken
      return makeMockResponse({
        access_token: 'acc-token-2',
        expires_in: 1800,
      })
    }
    return makeMockResponse({ error: 'unsupported_grant_type' }, { status: 400 })
  }

  const beforeExchange = Date.now()
  const exchanged = await exchangeAuthCode({
    clientId: 'cid-123',
    code: 'auth-code-xyz',
    verifier: 'pkce-verifier-xyz',
    redirectUri: 'http://127.0.0.1:8989/login',
    fetchImpl: mockFetch,
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://accounts.spotify.com/api/token')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['Content-Type'], 'application/x-www-form-urlencoded')
  const exParams = new URLSearchParams(calls[0].init.body)
  assert.equal(exParams.get('grant_type'), 'authorization_code')
  assert.equal(exParams.get('client_id'), 'cid-123')
  assert.equal(exParams.get('code'), 'auth-code-xyz')
  assert.equal(exParams.get('code_verifier'), 'pkce-verifier-xyz')
  assert.equal(exParams.get('redirect_uri'), 'http://127.0.0.1:8989/login')

  assert.equal(exchanged.accessToken, 'acc-token-1')
  assert.equal(exchanged.refreshToken, 'ref-token-1')
  assert.ok(exchanged.expiresAt >= beforeExchange + 3500 * 1000)

  const refreshed = await refreshAccessToken({
    clientId: 'cid-123',
    refreshToken: 'ref-token-1',
    fetchImpl: mockFetch,
  })
  assert.equal(calls.length, 2)
  const refParams = new URLSearchParams(calls[1].init.body)
  assert.equal(refParams.get('grant_type'), 'refresh_token')
  assert.equal(refParams.get('refresh_token'), 'ref-token-1')
  assert.equal(refreshed.accessToken, 'acc-token-2')
  assert.equal(refreshed.refreshToken, 'ref-token-1')

  // Failure response surfaces error_description
  await assert.rejects(
    () => exchangeAuthCode({
      clientId: 'cid-123',
      code: 'bad',
      verifier: 'v',
      redirectUri: 'http://127.0.0.1:8989/login',
      fetchImpl: async () => makeMockResponse({ error_description: 'Invalid authorization code' }, { status: 400 }),
    }),
    /Invalid authorization code/
  )
})

test('fetchLikedSongs, fetchPlaylists, fetchPlaylistTracks, and searchTracks handle pagination and HTTP 429 Retry-After', async () => {
  const makeRawTrack = (id, name, artist, album = 'Album') => ({
    id,
    uri: `spotify:track:${id}`,
    name,
    type: 'track',
    is_local: false,
    artists: [{ name: artist }],
    album: {
      name: album,
      release_date: '2020-05-01',
      images: [{ url: 'https://img/large.jpg' }, { url: 'https://img/small.jpg' }],
    },
    track_number: 1,
    disc_number: 1,
    duration_ms: 215000,
    external_ids: { isrc: 'usabc2000001' },
    explicit: false,
    external_urls: { spotify: `https://open.spotify.com/track/${id}` },
  })

  // 1. fetchLikedSongs with 2 pages + HTTP 429 Retry-After on page 2 + skips episodes/local
  let likedPage2Attempts = 0
  const likedProgress = []
  const likedResult = await fetchLikedSongs('tok-1', {
    onProgress: (p) => likedProgress.push(p),
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer tok-1')
      if (url === 'https://api.spotify.com/v1/me/tracks?limit=50') {
        return makeMockResponse({
          total: 3,
          next: 'https://api.spotify.com/v1/me/tracks?offset=50&limit=50',
          items: [
            { added_at: '2025-01-01T00:00:00Z', track: makeRawTrack('trk1', 'Song One', 'Artist A') },
            { added_at: '2025-01-02T00:00:00Z', track: { id: 'ep1', name: 'Podcast', type: 'episode', artists: [{ name: 'Host' }] } },
            { added_at: '2025-01-03T00:00:00Z', track: { id: 'loc1', name: 'Local', type: 'track', is_local: true, artists: [{ name: 'A' }] } },
          ],
        })
      }
      if (url === 'https://api.spotify.com/v1/me/tracks?offset=50&limit=50') {
        likedPage2Attempts += 1
        if (likedPage2Attempts === 1) {
          return makeMockResponse({}, { status: 429, headers: { 'Retry-After': '1' } })
        }
        return makeMockResponse({
          total: 3,
          next: null,
          items: [
            { added_at: '2025-01-04T00:00:00Z', track: makeRawTrack('trk2', 'Song Two', 'Artist B') },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })

  assert.equal(likedPage2Attempts, 2)
  assert.equal(likedResult.total, 3)
  assert.equal(likedResult.tracks.length, 2)
  assert.equal(likedResult.tracks[0].title, 'Song One')
  assert.equal(likedResult.tracks[0].isrc, 'USABC2000001')
  assert.equal(likedResult.tracks[0].duration, 215)
  assert.equal(likedResult.tracks[0].addedAt, '2025-01-01T00:00:00Z')
  assert.equal(likedResult.tracks[1].title, 'Song Two')
  assert.equal(likedProgress.length, 2)

  // 2. fetchPlaylists with 2 pages
  const playlists = await fetchPlaylists('tok-1', {
    fetchImpl: async (url) => {
      if (url === 'https://api.spotify.com/v1/me/playlists?limit=50') {
        return makeMockResponse({
          next: 'https://api.spotify.com/v1/me/playlists?offset=50&limit=50',
          items: [
            { id: 'pl1', name: 'Chill', owner: { display_name: 'Alice' }, tracks: { total: 12 }, images: [{ url: 'https://img/p1.jpg' }], public: true },
          ],
        })
      }
      if (url === 'https://api.spotify.com/v1/me/playlists?offset=50&limit=50') {
        return makeMockResponse({
          next: null,
          items: [
            { id: 'pl2', name: 'Focus', owner: { id: 'bob' }, tracks: { total: 5 }, images: [], public: false },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })
  assert.equal(playlists.length, 2)
  assert.deepEqual(playlists.map(p => [p.id, p.name, p.owner, p.total]), [
    ['pl1', 'Chill', 'Alice', 12],
    ['pl2', 'Focus', 'bob', 5],
  ])

  // 3. fetchPlaylistTracks with URI prefix + pagination + invalid ID rejection
  const validId = '37i9dQZF1DXcBWIGoYBM5M'
  const plTracks = await fetchPlaylistTracks('tok-1', `spotify:playlist:${validId}`, {
    fetchImpl: async (url) => {
      if (url === `https://api.spotify.com/v1/playlists/${validId}/tracks?limit=100`) {
        return makeMockResponse({
          total: 2,
          next: `https://api.spotify.com/v1/playlists/${validId}/tracks?offset=100&limit=100`,
          items: [{ track: makeRawTrack('p1', 'Track Alpha', 'Band X') }],
        })
      }
      if (url === `https://api.spotify.com/v1/playlists/${validId}/tracks?offset=100&limit=100`) {
        return makeMockResponse({
          total: 2,
          next: null,
          items: [{ track: makeRawTrack('p2', 'Track Beta', 'Band Y') }],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    },
  })
  assert.equal(plTracks.playlistId, validId)
  assert.equal(plTracks.total, 2)
  assert.deepEqual(plTracks.tracks.map(t => t.title), ['Track Alpha', 'Track Beta'])

  await assert.rejects(() => fetchPlaylistTracks('tok-1', 'bad-id'), /Invalid Spotify playlist ID/i)

  // 4. searchTracks (empty query short-circuit + limit clamping + encoding)
  let searchCalls = 0
  const emptySearch = await searchTracks('tok-1', '   ', {
    fetchImpl: async () => { searchCalls++; return makeMockResponse({}) },
  })
  assert.deepEqual(emptySearch, [])
  assert.equal(searchCalls, 0)

  let capturedSearchUrl = ''
  const found = await searchTracks('tok-1', 'Daft Punk & Pharrell', {
    limit: 99,
    fetchImpl: async (url) => {
      capturedSearchUrl = url
      return makeMockResponse({
        tracks: {
          items: [makeRawTrack('s1', 'Get Lucky', 'Daft Punk')],
        },
      })
    },
  })
  assert.equal(capturedSearchUrl, 'https://api.spotify.com/v1/search?type=track&limit=50&q=Daft%20Punk%20%26%20Pharrell')
  assert.equal(found.length, 1)
  assert.equal(found[0].title, 'Get Lucky')
})

test('matchSpotifyTracks cross-matches against DAC and local libraries with normalization and virtual-track filtering', () => {
  const spotifyTracks = [
    {
      id: 'sp1',
      title: 'Get Lucky (feat. Pharrell Williams) - Radio Edit',
      artist: 'Daft Punk, Pharrell Williams',
      album: 'Random Access Memories',
    },
    {
      id: 'sp2',
      title: 'Time (Remastered 2011)',
      artist: 'Pink Floyd',
      album: 'The Dark Side of the Moon',
    },
    {
      id: 'sp3',
      title: 'Virtual Only Track',
      artist: 'Ghost Artist',
      album: 'Cloud',
    },
    {
      id: 'sp4',
      title: 'Stream Only Track',
      artist: 'Stream Artist',
      album: 'Online',
    },
    {
      id: 'sp5',
      title: 'Truly Missing Song',
      artist: 'Unknown Band',
      album: 'Nowhere',
    },
  ]

  const localTracks = [
    {
      id: 101,
      file_path: '/music/Daft Punk/RAM/08 - Get Lucky.flac',
      title: 'Get Lucky',
      artist: 'Daft Punk',
      album: 'Random Access Memories',
      track_num: 8,
      year: 2013,
      genre: 'Electronic',
      bitrate: 1024,
    },
    {
      id: 102,
      file_path: '/music/Pink Floyd/DSOTM/04 - Time.flac',
      title: 'Time',
      artist: 'Pink Floyd',
      album: 'The Dark Side of the Moon',
      track_num: 4,
      year: 1973,
      genre: 'Rock',
      bitrate: 980,
    },
    {
      id: 103,
      file_path: 'ghost://tidal/999',
      title: 'Virtual Only Track',
      artist: 'Ghost Artist',
    },
    {
      id: 104,
      file_path: 'stream://youtube/888',
      title: 'Stream Only Track',
      artist: 'Stream Artist',
    },
  ]

  const dacTracks = [
    {
      relativePath: 'Daft Punk/RAM/08 - Get Lucky.flac',
      title: 'Get Lucky',
      artist: 'Daft Punk',
      qualityLabel: 'FLAC 24-bit 88.2kHz',
      qualityTier: 'hires',
      size: 62000000,
    },
  ]

  const { tracks, stats } = matchSpotifyTracks(spotifyTracks, localTracks, dacTracks)

  assert.deepEqual(stats, {
    total: 5,
    onDac: 1,
    onDacLossless: 1,
    onDacLossy: 0,
    inLocalOnly: 1,
    missing: 3,
  })

  const byId = new Map(tracks.map(t => [t.id, t]))

  // sp1: normalized feat + radio edit -> matched on both DAC and local; status prioritizes on_dac
  const sp1 = byId.get('sp1')
  assert.equal(sp1.matchStatus, 'on_dac')
  assert.equal(sp1.dacIsLossy, false)
  assert.deepEqual(sp1.dacMatch, {
    relativePath: 'Daft Punk/RAM/08 - Get Lucky.flac',
    qualityLabel: 'FLAC 24-bit 88.2kHz',
    qualityTier: 'hires',
    lossless: false,
    size: 62000000,
  })
  assert.equal(sp1.localMatch.id, 101)
  assert.equal(sp1.localMatch.file_path, '/music/Daft Punk/RAM/08 - Get Lucky.flac')

  // sp2: normalized remaster suffix -> matched in local only
  const sp2 = byId.get('sp2')
  assert.equal(sp2.matchStatus, 'in_local')
  assert.equal(sp2.dacMatch, null)
  assert.equal(sp2.localMatch.id, 102)
  assert.equal(sp2.localMatch.year, 1973)

  // sp3 & sp4: ghost:// and stream:// local tracks MUST be ignored -> missing
  assert.equal(byId.get('sp3').matchStatus, 'missing')
  assert.equal(byId.get('sp3').localMatch, null)
  assert.equal(byId.get('sp4').matchStatus, 'missing')
  assert.equal(byId.get('sp4').localMatch, null)

  // sp5: missing
  assert.equal(byId.get('sp5').matchStatus, 'missing')
  assert.equal(byId.get('sp5').dacMatch, null)
  assert.equal(byId.get('sp5').localMatch, null)
})

test('exportTracksCsv and exportTracksJson format metadata and escape CSV special characters', () => {
  const sample = [
    {
      title: 'Hello, "World"',
      artist: 'Artist A, Artist B',
      album: 'Line1\nLine2',
      year: 2024,
      duration: 199.6,
      isrc: 'USXYZ2400001',
      matchStatus: 'on_dac',
      dacMatch: { relativePath: 'Artist A/Album/01 - Hello.flac' },
      localMatch: { file_path: '/music/hello.flac' },
      spotifyUrl: 'https://open.spotify.com/track/abc',
    },
    {
      title: 'Plain Track',
      artist: 'Solo',
      album: 'Simple',
      year: null,
      duration: 0,
      isrc: null,
      matchStatus: 'missing',
      dacMatch: null,
      localMatch: null,
      spotifyUrl: '',
    },
  ]

  const csv = exportTracksCsv(sample)
  assert.equal(
    csv,
    [
      'Title,Artist,Album,Year,DurationSec,ISRC,Status,DACPath,LocalPath,SpotifyURL',
      '"Hello, ""World""","Artist A, Artist B","Line1\nLine2",2024,200,USXYZ2400001,on_dac,Artist A/Album/01 - Hello.flac,/music/hello.flac,https://open.spotify.com/track/abc',
      'Plain Track,Solo,Simple,,,,missing,,,',
      '',
    ].join('\r\n')
  )

  const jsonStr = exportTracksJson(sample)
  const parsed = JSON.parse(jsonStr)
  assert.equal(parsed.count, 2)
  assert.ok(Number.isFinite(Date.parse(parsed.exportedAt)))
  assert.deepEqual(parsed.tracks, sample)
})
