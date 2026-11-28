'use strict'

const { getDB } = require('./db')
const dac = require('../dac/manager')
const t3Llm = require('../dac/t3Llm')

// Last scanned DAC snapshot cached in memory so Spotify matcher can cross-check instantly.
let lastDacScan = null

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

function getDacConfig() {
  const rootPath = getSetting('dac_root_path', '')
  const template = getSetting('dac_organize_template', dac.DEFAULT_TEMPLATE) || dac.DEFAULT_TEMPLATE
  let recentPaths = []
  try {
    const parsed = JSON.parse(getSetting('dac_recent_paths', '[]'))
    if (Array.isArray(parsed)) recentPaths = parsed.filter(p => typeof p === 'string' && p.trim())
  } catch {}
  return {
    rootPath,
    template,
    recentPaths,
    presets: dac.TEMPLATE_PRESETS,
  }
}

function getLastDacScan() {
  return lastDacScan
}

function registerDacHandlers(ipcMain, { getWindow } = {}) {
  const sendProgress = (channel, payload) => {
    try {
      const win = getWindow?.()
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
    } catch {}
  }

  ipcMain.handle('dac:detectDevices', async () => {
    try { return { devices: await dac.detectMountedDevices() } }
    catch (error) { return { devices: [], error: error.message } }
  })

  ipcMain.handle('dac:getConfig', () => getDacConfig())

  ipcMain.handle('dac:setConfig', (_, patch = {}) => {
    const current = getDacConfig()
    if (typeof patch.rootPath === 'string') {
      const cleaned = patch.rootPath.trim()
      setSetting('dac_root_path', cleaned)
      if (cleaned) {
        const nextRecent = [cleaned, ...current.recentPaths.filter(p => p !== cleaned)].slice(0, 8)
        setSetting('dac_recent_paths', JSON.stringify(nextRecent))
      }
      if (lastDacScan && lastDacScan.rootPath !== cleaned) lastDacScan = null
    }
    if (typeof patch.template === 'string' && patch.template.trim()) {
      setSetting('dac_organize_template', patch.template.trim())
    }
    return getDacConfig()
  })

  ipcMain.handle('dac:scan', async (_, rootPath) => {
    const target = String(rootPath || getDacConfig().rootPath || '').trim()
    if (!target) return { error: 'Select a DAC storage folder first.' }
    try {
      const result = await dac.scanDacRoot(target, {
        onProgress: (p) => sendProgress('dac:scanProgress', p),
      })
      lastDacScan = result
      return result
    } catch (error) {
      return { error: error.message }
    }
  })

  ipcMain.handle('dac:createFolder', async (_, { rootPath, relativeDir } = {}) => {
    try {
      return await dac.createFolder(rootPath || getDacConfig().rootPath, relativeDir)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:rename', async (_, { rootPath, from, to } = {}) => {
    try {
      return await dac.renameEntry(rootPath || getDacConfig().rootPath, from, to)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:delete', async (_, { rootPath, paths, useTrash = true } = {}) => {
    try {
      return await dac.deleteEntries(rootPath || getDacConfig().rootPath, paths, { useTrash })
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:pruneEmpty', async (_, { rootPath, dryRun = true } = {}) => {
    try {
      return await dac.pruneEmptyFolders(rootPath || getDacConfig().rootPath, { dryRun: Boolean(dryRun) })
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:editTags', async (_, { rootPath, relativePath, patch } = {}) => {
    try {
      return await dac.editTrackTags(rootPath || getDacConfig().rootPath, relativePath, patch)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:planReorganize', async (_, { rootPath, tracks, template } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      const list = Array.isArray(tracks) ? tracks : (lastDacScan?.tracks || [])
      return dac.planReorganize(targetRoot, list, template || getDacConfig().template)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:planSmartSort', async (_, { rootPath, tracks, groupLooseMin = 2, onlyExisting = false } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      const list = Array.isArray(tracks) ? tracks : (lastDacScan?.tracks || [])
      const dacSnapshot = lastDacScan?.rootPath === targetRoot ? lastDacScan : null
      return dac.planSmartSort(targetRoot, list, dacSnapshot, { groupLooseMin, onlyExisting })
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:applyReorganize', async (_, { rootPath, operations, pruneEmpty = true } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      const res = await dac.applyReorganize(targetRoot, operations, { pruneEmpty })
      lastDacScan = null
      return res
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:exportPlaylist', async (_, payload = {}) => {
    try {
      const targetRoot = payload.rootPath || getDacConfig().rootPath
      return await dac.exportDacPlaylist(targetRoot, payload)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:planSyncLocal', async (_, { rootPath, trackIds, tracks, template } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      let localList = Array.isArray(tracks) ? tracks : []
      if (!localList.length && Array.isArray(trackIds) && trackIds.length) {
        const db = getDB()
        const placeholders = trackIds.map(() => '?').join(',')
        localList = db.prepare(`SELECT id, file_path, title, artist, album, album_artist, track_num, year, genre, bitrate FROM tracks WHERE id IN (${placeholders})`).all(...trackIds)
      }
      const dacTracks = lastDacScan?.rootPath === targetRoot ? lastDacScan.tracks : []
      return await dac.planLocalSyncToDac(targetRoot, localList, dacTracks, template || getDacConfig().template)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:applySyncLocal', async (_, { rootPath, operations } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      const res = await dac.applyLocalSyncToDac(targetRoot, operations, {
        onProgress: (p) => sendProgress('dac:syncProgress', p),
      })
      lastDacScan = null
      return res
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:planSmartPlacement', async (_, payload = {}) => {
    try {
      const targetRoot = payload.rootPath || getDacConfig().rootPath
      const dacSnapshot = lastDacScan?.rootPath === targetRoot ? lastDacScan : null
      return await dac.planSmartPlacement(targetRoot, payload.tracks || [], dacSnapshot, payload)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:applySmartPlacement', async (_, { rootPath, plan, cleanupStageDir } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      const res = await dac.applySmartPlacement(targetRoot, plan, {
        onProgress: (p) => sendProgress('dac:syncProgress', p),
      })
      if (cleanupStageDir) {
        try { await require('fs-extra').remove(cleanupStageDir) } catch {}
      }
      lastDacScan = null
      return res
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:stageZip', async () => {
    try {
      const { dialog } = require('electron')
      const win = getWindow?.()
      const picked = await dialog.showOpenDialog(win || undefined, {
        title: 'Import Lossless ZIP Archive to DAC',
        properties: ['openFile'],
        filters: [{ name: 'ZIP Archives', extensions: ['zip'] }],
      })
      const zipPath = picked.filePaths?.[0]
      if (picked.canceled || !zipPath) return { canceled: true }
      return await dac.stageAudioArchive(zipPath)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:prepareFullLibrarySync', async (_, { rootPath } = {}) => {
    try {
      const targetRoot = rootPath || getDacConfig().rootPath
      if (!targetRoot) return { error: 'Select a DAC storage folder first.' }
      const db = getDB()
      const localTracks = db.prepare(
        "SELECT id, file_path, title, artist, album, album_artist, track_num, year, genre, bitrate, sample_rate, bit_depth FROM tracks WHERE file_path NOT LIKE 'ghost://%' AND file_path NOT LIKE 'stream://%'"
      ).all()
      const dacTracks = lastDacScan?.rootPath === targetRoot ? (lastDacScan.tracks || []) : []
      return dac.selectLocalLibraryForDacSync(localTracks, dacTracks)
    } catch (error) { return { error: error.message } }
  })

  ipcMain.handle('dac:t3ListModels', async () => {
    try { return await t3Llm.listT3Models() }
    catch (error) { return { ok: false, providers: [], error: error.message } }
  })

  ipcMain.handle('dac:t3SuggestPlacement', async (_, payload = {}) => {
    try { return await t3Llm.suggestPlacementWithT3(payload) }
    catch (error) { return { ok: false, placements: {}, error: error.message } }
  })
}

module.exports = { registerDacHandlers, getLastDacScan }
