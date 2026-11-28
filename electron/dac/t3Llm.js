'use strict'

// Lightweight client for the local T3Code backend (http://127.0.0.1:3773).
// Lists available models across ready T3Code providers and asks the chosen model
// to autofill DAC folder placements for tracks while respecting existing folders.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)

const DEFAULT_ORIGIN = (process.env.T1CODE_T3_ORIGIN || 'http://127.0.0.1:3773').replace(/\/+$/, '')
const ORCHESTRATION_PROTOCOL = '2'
const TOKEN_CACHE_FILE = path.join(os.homedir(), '.config', 'lokal-music', 't3-session.json')
const T1_CONNECTION_FILE = path.join(os.homedir(), '.config', 't1code', 't3-connection.json')
const SCRATCH_WORKSPACE = path.join(os.tmpdir(), 'lokal-dapper-t3-workspace')

async function checkT3Reachable(origin = DEFAULT_ORIGIN) {
  try {
    const res = await fetch(`${origin}/.well-known/t3/environment`, { signal: AbortSignal.timeout(2000) })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function ensureT3Running(origin = DEFAULT_ORIGIN) {
  let env = await checkT3Reachable(origin)
  if (env) return env
  if (origin === 'http://127.0.0.1:3773' && process.platform === 'linux') {
    try {
      await execFileAsync('systemctl', ['--user', 'start', 't3code-backend.service'], { timeout: 15000 })
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        env = await checkT3Reachable(origin)
        if (env) return env
        await new Promise(r => setTimeout(r, 350))
      }
    } catch {}
  }
  throw new Error(`T3Code backend is not reachable at ${origin}. Start t3code-backend.service or open T3Code first.`)
}

async function isTokenValid(origin, token) {
  if (!token) return false
  try {
    const res = await fetch(`${origin}/api/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) return false
    const json = await res.json()
    return Boolean(json?.authenticated)
  } catch {
    return false
  }
}

function findT3Executable() {
  const bases = [
    path.join(os.homedir(), '.local', 'share', 'omarchy', 'aur-apps', 't3code-bin'),
    '/opt/t3code',
  ]
  const candidates = []
  for (const base of bases) {
    if (!fs.existsSync(base)) continue
    try {
      for (const entry of fs.readdirSync(base)) {
        const p = path.join(base, entry, 'payload', 't3code')
        if (fs.existsSync(p)) candidates.push(p)
      }
    } catch {}
    const direct = path.join(base, 't3code')
    if (fs.existsSync(direct)) candidates.push(direct)
  }
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return candidates[0] || null
}

async function getT3Token(origin = DEFAULT_ORIGIN) {
  if (process.env.T1CODE_T3_TOKEN && await isTokenValid(origin, process.env.T1CODE_T3_TOKEN)) {
    return process.env.T1CODE_T3_TOKEN
  }
  for (const file of [TOKEN_CACHE_FILE, T1_CONNECTION_FILE]) {
    try {
      if (!fs.existsSync(file)) continue
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (saved?.origin === origin && saved?.token && await isTokenValid(origin, saved.token)) {
        return saved.token
      }
    } catch {}
  }

  const exe = findT3Executable()
  if (!exe) throw new Error('Could not find installed T3Code binary to issue a session token.')
  const entry = path.join(path.dirname(exe), 'resources', 'app.asar', 'apps', 'server', 'dist', 'bin.mjs')
  const { stdout } = await execFileAsync(
    exe,
    [entry, 'auth', 'session', 'issue', '--base-dir', path.join(os.homedir(), '.t3'), '--label', 'LoKal-DAPper', '--token-only'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20000 }
  )
  const token = String(stdout || '').trim()
  if (!token) throw new Error('T3Code returned an empty session token.')

  try {
    await fsp.mkdir(path.dirname(TOKEN_CACHE_FILE), { recursive: true })
    await fsp.writeFile(TOKEN_CACHE_FILE, JSON.stringify({ origin, token }), { mode: 0o600 })
  } catch {}
  return token
}

function openT3Client(origin, token) {
  const WebSocket = require('ws')
  return new Promise((resolve, reject) => {
    const wsUrl = `${origin.replace(/^http/, 'ws')}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL}`
    const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${token}` } })
    let nextId = 1
    const pending = new Map()

    const cleanup = () => {
      for (const p of pending.values()) {
        if (p.timer) clearTimeout(p.timer)
        p.reject(new Error('T3 connection closed'))
      }
      pending.clear()
    }

    ws.on('unexpected-response', (_, res) => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => reject(new Error(`T3 backend refused WebSocket (HTTP ${res.statusCode}): ${body.slice(0, 200)}`)))
    })
    ws.on('error', err => reject(err))
    ws.on('close', cleanup)
    ws.on('message', raw => {
      let envelope
      try { envelope = JSON.parse(String(raw)) } catch { return }
      for (const msg of Array.isArray(envelope) ? envelope : [envelope]) {
        if (msg._tag === 'Ping') {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: 'Pong' }))
          continue
        }
        const id = String(msg.requestId || '')
        const entry = pending.get(id)
        if (!entry) continue
        if (msg._tag === 'Chunk') {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: 'Ack', requestId: id }))
          for (const val of msg.values || []) entry.stream?.(val)
          continue
        }
        if (msg._tag === 'Exit') {
          pending.delete(id)
          if (entry.timer) clearTimeout(entry.timer)
          if (msg.exit?._tag === 'Success') entry.resolve(msg.exit.value)
          else entry.reject(new Error(JSON.stringify(msg.exit?.cause || 'T3 RPC error')))
        }
      }
    })

    ws.on('open', () => {
      const rpc = (tag, payload = {}, timeoutMs = 30000) => new Promise((res, rej) => {
        const id = String(nextId++)
        const timer = timeoutMs ? setTimeout(() => {
          pending.delete(id)
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: 'Interrupt', requestId: id }))
          rej(new Error(`T3 request timed out: ${tag}`))
        }, timeoutMs) : null
        pending.set(id, { resolve: res, reject: rej, timer })
        ws.send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] }))
      })

      const stream = (tag, payload, onValue, onError = () => {}) => {
        const id = String(nextId++)
        pending.set(id, { resolve: () => {}, reject: onError, timer: null, stream: onValue })
        ws.send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] }))
        return () => {
          pending.delete(id)
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: 'Interrupt', requestId: id }))
        }
      }

      const close = () => { try { ws.close() } catch {} }
      resolve({ rpc, stream, close })
    })
  })
}

async function listT3Models({ origin = DEFAULT_ORIGIN } = {}) {
  await ensureT3Running(origin)
  const token = await getT3Token(origin)
  const client = await openT3Client(origin, token)
  try {
    const config = await client.rpc('server.getConfig', {}, 15000)
    const providers = (config?.providers || [])
      .filter(p => p.status === 'ready' && Array.isArray(p.models) && p.models.length > 0)
      .map(p => ({
        driver: p.driver || p.provider,
        instanceId: p.instanceId || p.driver || p.provider,
        label: p.label || p.instanceId || p.driver || p.provider,
        models: p.models.map(m => ({
          slug: m.slug || m.id,
          name: m.name || m.displayName || m.slug || m.id,
        })),
      }))
    return { ok: true, origin, providers }
  } finally {
    client.close()
  }
}

function extractJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  // Prefer fenced JSON block if present
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fence ? fence[1].trim() : raw
  try {
    const parsed = JSON.parse(candidate)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(candidate.slice(first, last + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  return null
}

/**
 * Ask a T3Code LLM model to assign clean DAC folder paths for a batch of tracks,
 * respecting the existing folder layout on the DAC.
 */
async function suggestPlacementWithT3({
  origin = DEFAULT_ORIGIN,
  driver,
  instanceId,
  model,
  existingFolders = [],
  tracks = [],
  timeoutMs = 90000,
} = {}) {
  if (!driver || !model) throw new Error('Select a T3Code model first.')
  if (!Array.isArray(tracks) || !tracks.length) return { ok: true, placements: {} }

  await ensureT3Running(origin)
  const token = await getT3Token(origin)
  await fsp.mkdir(SCRATCH_WORKSPACE, { recursive: true })

  const client = await openT3Client(origin, token)
  let threadId = null
  try {
    // Find or create a dedicated lightweight scratch project for DAC organization
    const shell = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { stop(); reject(new Error('T3 shell snapshot timed out')) }, 15000)
      const stop = client.stream('orchestration.subscribeShell', {}, (item) => {
        if (item.kind !== 'snapshot') return
        clearTimeout(timer)
        stop()
        resolve(item.snapshot)
      }, err => { clearTimeout(timer); reject(err) })
    })

    let projectId = (shell?.projects || []).find(p => p.workspaceRoot === SCRATCH_WORKSPACE)?.id
    if (!projectId) {
      projectId = `proj_${crypto.randomUUID()}`
      await client.rpc('orchestration.dispatchCommand', {
        type: 'project.create',
        commandId: `cmd_${crypto.randomUUID()}`,
        projectId,
        title: 'LoKal-DAPper Sorter',
        workspaceRoot: SCRATCH_WORKSPACE,
        defaultModelSelection: { provider: driver, instanceId: instanceId || driver, model },
        createdAt: new Date().toISOString(),
      }, 15000)
    }

    threadId = `thr_${crypto.randomUUID()}`
    const modelSelection = { provider: driver, instanceId: instanceId || driver, model }
    await client.rpc('orchestration.dispatchCommand', {
      type: 'thread.create',
      commandId: `cmd_${crypto.randomUUID()}`,
      threadId,
      projectId,
      title: 'DAC Folder Placement',
      modelSelection,
      interactionMode: 'default',
      runtimeMode: 'approval-required',
      branch: null,
      worktreePath: null,
      createdAt: new Date().toISOString(),
    }, 15000)

    const compactTracks = tracks.slice(0, 80).map(t => ({
      key: String(t.itemKey || t.id || t.relativeFrom),
      title: String(t.title || ''),
      artist: String(t.artist || ''),
      album: String(t.album || ''),
      genre: String(t.genre || ''),
      current: String(t.currentFolder || ''),
    }))

    const prompt = [
      'You organize music files on a portable DAP/SD card.',
      'Do NOT run any tools or shell commands. Reply ONLY with a single valid JSON object mapping each track "key" to its best relative folder path on the DAP.',
      '',
      'Rules:',
      '1. Strongly prefer existing folders on the DAP when they fit (for example, Spanish rock goes under a Spanish rock folder, English/international rock under an international rock folder, rap under the rap folder, etc.).',
      '2. Match language, genre, and artist accurately (e.g. Avril Lavigne is international pop-rock, NOT Spanish rock; Spanish artists like Extremoduro/Loquillo/Fito go in Spanish rock; Spanish rap artists like Metrika/Jaloner/Iban go under the Rap folder).',
      '3. If an existing artist folder already exists (even with different accents/casing like Ibán -> Iban), use that EXACT existing folder path.',
      '4. If multiple tracks share the same artist and belong inside a genre folder, you may place them in "<GenreFolder>/<Artist>" or directly in "<GenreFolder>" if singletons fit better.',
      '5. Never include the filename in the path — return ONLY the folder path (forward slashes, no leading/trailing slash).',
      '',
      `Existing folders on DAP:\n${JSON.stringify(existingFolders, null, 2)}`,
      '',
      `Tracks to place:\n${JSON.stringify(compactTracks, null, 2)}`,
    ].join('\n')

    const assistantText = await new Promise((resolve, reject) => {
      let settled = false
      let latestAssistant = ''
      let sawRunning = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stop()
        if (latestAssistant) resolve(latestAssistant)
        else reject(new Error('T3Code model timed out before replying.'))
      }, timeoutMs)

      const finish = (err, text) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stop()
        if (err) reject(err)
        else resolve(text)
      }

      const inspectThread = (thread) => {
        if (!thread) return
        const msgs = Array.isArray(thread.messages) ? thread.messages : []
        const assistants = msgs.filter(m => m.role === 'assistant' && String(m.text || '').trim())
        if (assistants.length) {
          latestAssistant = String(assistants[assistants.length - 1].text || '')
        }
        const status = thread.session?.status
        if (status === 'running' || status === 'starting') sawRunning = true
        const lastAssistant = assistants[assistants.length - 1]
        if (lastAssistant && lastAssistant.streaming === false && latestAssistant) {
          finish(null, latestAssistant)
          return
        }
        if (sawRunning && status === 'error') {
          finish(new Error(thread.session?.lastError || 'T3Code model turn failed.'))
          return
        }
        if (sawRunning && (status === 'ready' || status === 'idle' || status === 'stopped') && latestAssistant) {
          finish(null, latestAssistant)
        }
      }

      const stop = client.stream('orchestration.subscribeThread', { threadId }, (item) => {
        if (item.kind === 'snapshot') {
          inspectThread(item.snapshot?.thread || item.snapshot)
        } else if (item.kind === 'event' || item.event || item.thread) {
          // Re-check thread state on domain updates
          if (item.thread) inspectThread(item.thread)
          const ev = item.event || item
          if (ev.type === 'thread.message-sent' && ev.payload?.role === 'assistant' && ev.payload?.text) {
            latestAssistant = String(ev.payload.text)
            if (ev.payload.streaming === false) finish(null, latestAssistant)
          }
          if (ev.type === 'thread.turn-diff-completed' || ev.type === 'thread.session-set') {
            const st = ev.payload?.session?.status
            if (st === 'running' || st === 'starting') sawRunning = true
            if (sawRunning && st === 'error') finish(new Error(ev.payload?.session?.lastError || 'T3Code turn failed'))
            if (sawRunning && (st === 'ready' || st === 'idle') && latestAssistant) finish(null, latestAssistant)
          }
        }
      }, err => finish(err))

      client.rpc('orchestration.dispatchCommand', {
        type: 'thread.turn.start',
        commandId: `cmd_${crypto.randomUUID()}`,
        threadId,
        message: {
          messageId: `msg_${crypto.randomUUID()}`,
          role: 'user',
          text: prompt,
          attachments: [],
        },
        provider: driver,
        modelSelection,
        model,
        assistantDeliveryMode: 'buffered',
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        createdAt: new Date().toISOString(),
      }, 20000).catch(err => finish(err))
    })

    const parsed = extractJsonObject(assistantText)
    if (!parsed) {
      throw new Error(`Model did not return valid JSON folder placements: ${assistantText.slice(0, 180)}`)
    }
    const placements = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') {
        placements[k] = v.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim()
      }
    }
    return { ok: true, placements }
  } finally {
    if (threadId) {
      await client.rpc('orchestration.dispatchCommand', {
        type: 'thread.delete',
        commandId: `cmd_${crypto.randomUUID()}`,
        threadId,
      }, 5000).catch(() => {})
    }
    client.close()
  }
}

module.exports = {
  listT3Models,
  suggestPlacementWithT3,
  extractJsonObject,
}
