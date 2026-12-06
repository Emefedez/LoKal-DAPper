'use strict'

const { app, shell, session, WebContentsView } = require('electron')
const { existsSync, realpathSync } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')

const scheme = 'echopod-editor'
const host = 'bundle'
const origin = `${scheme}://${host}`
const onlineOrigin = 'https://basilskywalk.github.io'
const pages = {
  editor: origin + '/index.html',
  gallery: origin + '/gallery.html',
  online: onlineOrigin + '/echopod/gallery.html',
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.toml': 'text/plain; charset=utf-8',
}
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; media-src 'self' blob:; base-uri 'none'"

const echoEditorScheme = {
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}

function isEditorPage(value) {
  try {
    const url = new URL(value)
    const page = url.pathname
    if (url.protocol === scheme + ':' && url.host === host) {
      return page === '/index.html' || page === '/gallery.html'
    }
    return url.origin === onlineOrigin && !url.username && !url.password &&
      ['/echopod/', '/echopod/index.html', '/echopod/gallery.html'].includes(page)
  } catch {
    return false
  }
}

function createEditorSession(root) {
  const guest = session.fromPartition('persist:echopod-editor')
  guest.setPermissionCheckHandler(() => false)
  guest.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  guest.protocol.handle(scheme, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.host !== host || request.method !== 'GET') return new Response(null, { status: 404 })
      const relative = decodeURIComponent(url.pathname).slice(1)
      if (!relative || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..')) {
        return new Response(null, { status: 404 })
      }
      const filename = path.resolve(root, relative)
      const real = await fs.realpath(filename)
      const relativeReal = path.relative(root, real)
      if (!relativeReal || relativeReal.startsWith('..' + path.sep) || relativeReal === '..' || path.isAbsolute(relativeReal)) {
        return new Response(null, { status: 404 })
      }
      return new Response(await fs.readFile(real), { headers: {
        'Content-Type': types[path.extname(real)] || 'application/octet-stream',
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  return guest
}

function positionEditor(win, view, bounds) {
  if (![bounds?.x, bounds?.y, bounds?.width, bounds?.height].every(Number.isFinite)) {
    throw new Error('EchoPod editor layout is unavailable.')
  }
  const zoom = win.webContents.getZoomFactor()
  const [windowWidth, windowHeight] = win.getContentSize()
  const x = Math.max(0, Math.min(windowWidth, Math.round(bounds.x * zoom)))
  const y = Math.max(0, Math.min(windowHeight, Math.round(bounds.y * zoom)))
  const width = Math.max(0, Math.min(windowWidth - x, Math.round(bounds.width * zoom)))
  const height = Math.max(0, Math.min(windowHeight - y, Math.round(bounds.height * zoom)))
  view.setBounds({ x, y, width, height })
  view.setVisible(width > 0 && height > 0)
}

function registerEchoEditorHandlers(ipcMain, getWindow) {
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build')
  const root = path.join(resources, 'echo-editor', 'site')
  let editorSession
  let active

  function close() {
    if (!active) return
    const { win, view, cleanup } = active
    active = null
    cleanup()
    if (!win.isDestroyed()) win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  function create(win) {
    editorSession ??= createEditorSession(realpathSync(root))
    const view = new WebContentsView({ webPreferences: {
      session: editorSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    } })
    const contents = view.webContents
    const openExternal = (url) => {
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'https:' &&
            ['github.com', 'basilskywalk.github.io'].includes(parsed.hostname) &&
            !parsed.username && !parsed.password) void shell.openExternal(parsed.href).catch(() => {})
      } catch {}
    }
    contents.on('will-navigate', (event) => {
      if (isEditorPage(event.url)) return
      event.preventDefault()
      openExternal(event.url)
    })
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && !isEditorPage(event.url)) event.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url)
      return { action: 'deny' }
    })
    const closeFromGuest = () => {
      if (active?.view !== view) return
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('echo-editor:closed')
      close()
    }
    contents.on('render-process-gone', closeFromGuest)
    const hostContents = win.webContents
    hostContents.once('did-start-loading', close)
    hostContents.once('render-process-gone', close)
    win.once('closed', close)
    const cleanup = () => {
      hostContents.removeListener('did-start-loading', close)
      hostContents.removeListener('render-process-gone', close)
      win.removeListener('closed', close)
    }
    active = { win, view, cleanup }
    view.setVisible(false)
    win.contentView.addChildView(view)
    return active
  }

  function hostWindow(event) {
    const win = getWindow()
    return win && !win.isDestroyed() && event.sender === win.webContents && !event.senderFrame?.parent ? win : null
  }

  ipcMain.handle('echo-editor:layout', async (event, { page, bounds } = {}) => {
    const win = hostWindow(event)
    if (!win) return { error: 'EchoPod editor is only available from the app window.' }
    if (page && !Object.hasOwn(pages, page)) return { error: 'Unknown EchoPod editor page.' }
    if (!active && !page) return { ok: true }
    if (!existsSync(path.join(root, 'index.html'))) return { error: 'The EchoPod editor bundle is missing from this build.' }
    let current
    try {
      if (active && active.win !== win) close()
      current = active || create(win)
      positionEditor(win, current.view, bounds)
      if (page && page !== current.page) {
        current.page = page
        await current.view.webContents.loadURL(pages[page])
      }
      return { ok: true }
    } catch (error) {
      if (current && active === current) close()
      return { error: error.message }
    }
  })

  ipcMain.handle('echo-editor:close', (event) => {
    if (hostWindow(event)) close()
  })
}

module.exports = { echoEditorScheme, registerEchoEditorHandlers }
