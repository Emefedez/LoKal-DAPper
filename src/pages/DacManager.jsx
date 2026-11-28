import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check, ChevronRight, Copy, Disc, ExternalLink, FileDown, Folder, FolderPlus,
  HardDrive, Heart, LayoutGrid, List, ListMusic, Music, PanelLeft, Pencil, Play,
  RefreshCw, Search, ShieldCheck, Trash2, Upload, Wand2, X,
} from 'lucide-react'
import { api } from '../api'
import { usePlayerStore } from '../store/player'
import { showToast } from '../components/Toaster'
import { usePageReady } from '../pageCache'

const PAGE_SIZE = 100

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let idx = 0
  let v = n
  while (v >= 1024 && idx < units.length - 1) { v /= 1024; idx++ }
  return `${v.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function tierBadgeClass(tier) {
  if (tier === 'hires') return 'border-amber-400/50 bg-amber-400/10 text-amber-300'
  if (tier === 'lossless') return 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300'
  if (tier === 'high') return 'border-sky-400/50 bg-sky-400/10 text-sky-300'
  return 'border-border bg-elevated text-muted'
}

function matchBadge(status) {
  if (status === 'on_dac') return { label: 'On DAC', cls: 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300' }
  if (status === 'in_local') return { label: 'In Local', cls: 'border-accent/50 bg-accent/10 text-accent' }
  return { label: 'Missing', cls: 'border-border bg-elevated text-muted' }
}

/** Deterministic subtle tonal hue for albums/folders without embedded cover art. */
const FALLBACK_PALETTES = [
  ['#1e293b', '#38bdf8'],
  ['#1f2937', '#34d399'],
  ['#272038', '#a78bfa'],
  ['#2b211b', '#fb923c'],
  ['#1b2a2f', '#2dd4bf'],
  ['#2a1f28', '#f472b6'],
]

function coverPalette(seed) {
  let h = 0
  const s = String(seed || 'dac')
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0
  return FALLBACK_PALETTES[Math.abs(h) % FALLBACK_PALETTES.length]
}

function CoverThumb({ src, label, size = 36, className = '' }) {
  const [bg, fg] = coverPalette(label)
  const initials = String(label || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('') || '♪'

  if (src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        style={{ width: size, height: size }}
        className={`shrink-0 rounded-[3px] border border-border/80 object-cover bg-elevated ${className}`}
      />
    )
  }
  return (
    <div
      style={{ width: size, height: size, backgroundColor: bg, color: fg }}
      className={`shrink-0 flex items-center justify-center rounded-[3px] border border-border/80 font-display font-semibold select-none ${size >= 64 ? 'text-lg' : 'text-[11px]'} ${className}`}
    >
      {initials}
    </div>
  )
}

function FolderTreeItem({ node, artworks, depth = 0, activeFolder, onSelect, onRename, onDelete }) {
  const [open, setOpen] = useState(depth < 1)
  const hasChildren = node.children?.length > 0
  const selected = activeFolder === node.relativePath
  const thumb = node.artworkKey ? artworks?.[node.artworkKey] : null

  return (
    <div>
      <div
        className={`group flex items-center gap-1.5 rounded-[3px] px-1.5 py-1 text-xs cursor-pointer ${
          selected ? 'bg-accent/15 text-accent border-l-2 border-accent' : 'text-muted hover:bg-elevated hover:text-text border-l-2 border-transparent'
        }`}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
      >
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); if (hasChildren) setOpen(v => !v); else onSelect(node.relativePath) }}
          className="w-3.5 shrink-0 text-center text-[10px] opacity-70 hover:opacity-100"
          aria-label={hasChildren ? (open ? 'Collapse folder' : 'Expand folder') : undefined}
        >
          {hasChildren ? (open ? '▾' : '▸') : '·'}
        </button>
        <button
          type="button"
          onClick={() => onSelect(node.relativePath)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {thumb
            ? <img src={thumb} alt="" className="h-4 w-4 shrink-0 rounded-[2px] object-cover" />
            : <Folder size={13} className="shrink-0 opacity-80" />}
          <span className="truncate font-medium">{node.relativePath ? node.name : 'All Folders'}</span>
        </button>
        <span className="shrink-0 tabular-nums text-[10px] opacity-65">{node.trackCount}</span>
        {node.relativePath && (
          <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button type="button" title="Rename folder" onClick={() => onRename(node.relativePath)} className="rounded-[2px] p-0.5 hover:text-text">
              <Pencil size={11} />
            </button>
            <button type="button" title="Delete folder" onClick={() => onDelete(node.relativePath)} className="rounded-[2px] p-0.5 hover:text-red-400">
              <Trash2 size={11} />
            </button>
          </span>
        )}
      </div>
      {open && hasChildren && node.children.map(child => (
        <FolderTreeItem
          key={child.relativePath}
          node={child}
          artworks={artworks}
          depth={depth + 1}
          activeFolder={activeFolder}
          onSelect={onSelect}
          onRename={onRename}
          onDelete={onDelete}
        />
      ))}
    </div>
  )
}

function findTreeNode(node, relPath) {
  if (!node) return null
  if (!relPath) return node
  if (node.relativePath === relPath) return node
  for (const child of node.children || []) {
    const found = findTreeNode(child, relPath)
    if (found) return found
  }
  return null
}

export default function DacManager() {
  usePageReady(true)
  const playQueue = usePlayerStore(s => s.playQueue)

  // Primary navigation inside DAC / DAP hub
  const [section, setSection] = useState('library') // library | reorganize | duplicates | spotify
  const [showFolderPane, setShowFolderPane] = useState(true)
  const [layoutMode, setLayoutMode] = useState('tree') // tree (grouped folder tree + cards) | list

  const [devices, setDevices] = useState([])
  const [config, setConfig] = useState({ rootPath: '', template: '{artist}/{album}/{track} - {title}', recentPaths: [], presets: [] })
  const [scan, setScan] = useState(null)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(null)
  const [error, setError] = useState('')

  // Folder-aware browser state (survives resizing & mode switches)
  const [activeFolder, setActiveFolder] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set())
  const [query, setQuery] = useState('')
  const [tierFilter, setTierFilter] = useState('all')
  const [selectedPaths, setSelectedPaths] = useState(() => new Set())
  const [inspectedTrack, setInspectedTrack] = useState(null)
  const [page, setPage] = useState(0)

  // Modals / dialogs
  const [editingTrack, setEditingTrack] = useState(null)
  const [tagDraft, setTagDraft] = useState({})
  const [renameModal, setRenameModal] = useState(null)
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [playlistModal, setPlaylistModal] = useState(null)
  const [prunePreview, setPrunePreview] = useState(null)

  // Smart Placement (Author / Genre / Playlist + fuzzy disambiguation + ZIP import)
  const [smartSourceTracks, setSmartSourceTracks] = useState([])
  const [smartStageDir, setSmartStageDir] = useState('')
  const [smartMode, setSmartMode] = useState('author') // author | playlist | both
  const [smartUseGenre, setSmartUseGenre] = useState(false)
  const [smartPlaylistName, setSmartPlaylistName] = useState('DAC Sync')
  const [smartOverrides, setSmartOverrides] = useState({})
  const [smartPlan, setSmartPlan] = useState(null)
  const [smartBusy, setSmartBusy] = useState(false)

  // Reorganize state
  const [template, setTemplate] = useState('{artist}/{album}/{track} - {title}')
  const [reorgPlan, setReorgPlan] = useState(null)
  const [reorgBusy, setReorgBusy] = useState(false)

  // Spotify OAuth PKCE & Sync state
  const [spStatus, setSpStatus] = useState({ connected: false, clientId: '', port: 8989, redirectUri: 'http://127.0.0.1:8989/login', profile: null })
  const [spClientId, setSpClientId] = useState('')
  const [spPort, setSpPort] = useState(8989)
  const [spConnecting, setSpConnecting] = useState(false)
  const [spSubTab, setSpSubTab] = useState('liked')
  const [spLoading, setSpLoading] = useState(false)
  const [spLoadProgress, setSpLoadProgress] = useState(null)
  const [spPlaylists, setSpPlaylists] = useState([])
  const [spAlbums, setSpAlbums] = useState([])
  const [spActivePlaylist, setSpActivePlaylist] = useState(null)
  const [spSearchQuery, setSpSearchQuery] = useState('')
  const [spTracks, setSpTracks] = useState([])
  const [spStats, setSpStats] = useState({ total: 0, onDac: 0, onDacLossless: 0, onDacLossy: 0, inLocalOnly: 0, missing: 0 })
  const [spAutoLoaded, setSpAutoLoaded] = useState(false)
  const [spStatusFilter, setSpStatusFilter] = useState('all')
  const [spFilterText, setSpFilterText] = useState('')
  const [spSelectedIds, setSpSelectedIds] = useState(() => new Set())
  const [spPage, setSpPage] = useState(0)
  const [syncPlan, setSyncPlan] = useState(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncProgress, setSyncProgress] = useState(null)
  const [buyLinksTrack, setBuyLinksTrack] = useState(null)
  const [buyLinks, setBuyLinks] = useState([])

  const refreshDevices = useCallback(async () => {
    const res = await api.dacDetectDevices()
    if (Array.isArray(res?.devices)) setDevices(res.devices)
  }, [])

  const runScan = useCallback(async (targetPath) => {
    const root = targetPath || config.rootPath
    if (!root) return
    setScanning(true)
    setError('')
    setScanProgress(null)
    const res = await api.dacScan(root)
    setScanning(false)
    setScanProgress(null)
    if (res?.error) { setError(res.error); return }
    setScan(res)
    setSelectedPaths(new Set())
    setReorgPlan(null)
    setPage(0)
    if (spTracks.length) {
      const rematched = await api.spotifyOauthRematch(spTracks)
      if (Array.isArray(rematched?.tracks)) {
        setSpTracks(rematched.tracks)
        setSpStats(rematched.stats)
      }
    }
  }, [config.rootPath, spTracks])

  useEffect(() => {
    let active = true
    ;(async () => {
      const [cfg, dev, sp] = await Promise.all([
        api.dacGetConfig(),
        api.dacDetectDevices(),
        api.spotifyOauthStatus(),
      ])
      if (!active) return
      if (cfg) {
        setConfig(cfg)
        if (cfg.template) setTemplate(cfg.template)
        if (cfg.rootPath) void runScan(cfg.rootPath)
      }
      if (Array.isArray(dev?.devices)) setDevices(dev.devices)
      if (sp) {
        setSpStatus(sp)
        setSpClientId(sp.clientId || '')
        setSpPort(sp.port || 8989)
      }
    })()
    const offScan = api.onDacScanProgress(p => setScanProgress(p))
    const offSync = api.onDacSyncProgress(p => setSyncProgress(p))
    const offSp = api.onSpotifyOauthProgress(p => setSpLoadProgress(p))
    return () => { active = false; offScan?.(); offSync?.(); offSp?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const selectRoot = async (nextRoot) => {
    if (!nextRoot) return
    const updated = await api.dacSetConfig({ rootPath: nextRoot })
    if (updated && !updated.error) setConfig(updated)
    setActiveFolder('')
    setInspectedTrack(null)
    await runScan(nextRoot)
  }

  const browseRoot = async () => {
    const picked = await window.electron?.openFolder?.()
    if (picked) await selectRoot(picked)
  }

  const artworks = scan?.artworks || {}
  const activeNode = useMemo(() => findTreeNode(scan?.tree, activeFolder), [scan?.tree, activeFolder])
  const childFolders = activeNode?.children || []
  const breadcrumbs = useMemo(() => {
    if (!activeFolder) return []
    const parts = activeFolder.split('/').filter(Boolean)
    return parts.map((label, i) => ({ label, path: parts.slice(0, i + 1).join('/') }))
  }, [activeFolder])

  // Tracks within activeFolder (and subfolders) matching query + quality tier
  const filteredTracks = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = scan?.tracks || []
    return list.filter(tr => {
      if (tierFilter !== 'all' && tr.qualityTier !== tierFilter) return false
      if (activeFolder && tr.folder !== activeFolder && !tr.folder.startsWith(`${activeFolder}/`)) return false
      if (!q) return true
      return (
        tr.title.toLowerCase().includes(q) ||
        tr.artist.toLowerCase().includes(q) ||
        tr.album.toLowerCase().includes(q) ||
        tr.relativePath.toLowerCase().includes(q) ||
        tr.ext.toLowerCase().includes(q)
      )
    })
  }, [scan, query, tierFilter, activeFolder])

  // Quality badge summary for each immediate child folder
  const folderQualityMap = useMemo(() => {
    const map = new Map()
    for (const tr of scan?.tracks || []) {
      for (const child of childFolders) {
        if (tr.folder === child.relativePath || tr.folder.startsWith(`${child.relativePath}/`)) {
          if (!map.has(child.relativePath) || tr.qualityTier === 'hires') {
            map.set(child.relativePath, { label: tr.qualityLabel, tier: tr.qualityTier })
          }
        }
      }
    }
    return map
  }, [scan?.tracks, childFolders])

  const totalPages = Math.max(1, Math.ceil(filteredTracks.length / PAGE_SIZE))
  const visibleTracks = useMemo(() => {
    const safePage = Math.min(page, totalPages - 1)
    return filteredTracks.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
  }, [filteredTracks, page, totalPages])

  // Group visible tracks by folder path for the normal tree view
  const groupedTracks = useMemo(() => {
    const groups = new Map()
    for (const tr of visibleTracks) {
      const key = tr.folder || ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(tr)
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [visibleTracks])

  const toggleGroupCollapse = (folderKey) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(folderKey)) next.delete(folderKey)
      else next.add(folderKey)
      return next
    })
  }

  // Auto-load Spotify Liked Songs & Playlists once connected when opening Spotify Sync
  useEffect(() => {
    if (section === 'spotify' && spStatus.connected && !spAutoLoaded && !spLoading) {
      setSpAutoLoaded(true)
      void loadSpotifyLiked()
      void loadSpotifyPlaylists()
    }
  }, [section, spStatus.connected, spAutoLoaded, spLoading]) // eslint-disable-line react-hooks/exhaustive-deps

  // Recompute Smart Placement dry-run whenever options/overrides change
  const recomputeSmartPlan = useCallback(async (tracks, opts = {}) => {
    if (!config.rootPath || !tracks?.length) return
    const plan = await api.dacPlanSmartPlacement({
      rootPath: config.rootPath,
      tracks,
      placementMode: opts.placementMode ?? smartMode,
      useGenreFolders: opts.useGenreFolders ?? smartUseGenre,
      playlistName: opts.playlistName ?? smartPlaylistName,
      overrides: opts.overrides ?? smartOverrides,
    })
    if (plan?.error) { showToast(plan.error); return }
    setSmartPlan(plan)
  }, [config.rootPath, smartMode, smartUseGenre, smartPlaylistName, smartOverrides])

  const openSmartPlacement = async (tracks, { playlistName = 'DAC Sync', stageDir = '' } = {}) => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    if (!tracks?.length) { showToast('No owned local files selected to add to the DAC.'); return }
    setSmartSourceTracks(tracks)
    setSmartStageDir(stageDir)
    setSmartPlaylistName(playlistName)
    setSmartOverrides({})
    await recomputeSmartPlan(tracks, { playlistName, overrides: {} })
  }

  const handleImportZip = async () => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    const res = await api.dacStageZip()
    if (res?.canceled) return
    if (res?.error) { showToast(res.error); return }
    await openSmartPlacement(res.tracks || [], { playlistName: 'Imported Archive', stageDir: res.stageDir || '' })
  }

  const executeSmartPlacement = async () => {
    if (!smartPlan) return
    setSmartBusy(true); setSyncProgress(null)
    const res = await api.dacApplySmartPlacement({
      rootPath: config.rootPath,
      plan: smartPlan,
      cleanupStageDir: smartStageDir || undefined,
    })
    setSmartBusy(false); setSyncProgress(null)
    if (res?.error) { showToast(res.error); return }
    const plMsg = res.playlistResult?.relativePath ? ` + saved ${res.playlistResult.relativePath}` : ''
    showToast(`Added ${res.copied?.length || 0} track(s) to DAC${plMsg}`)
    setSmartPlan(null)
    setSmartSourceTracks([])
    setSmartStageDir('')
    await runScan(config.rootPath)
  }

  const playDacTracks = (tracksToPlay, startIndex = 0) => {
    if (!tracksToPlay?.length || !playQueue) return
    const normalized = tracksToPlay.map(tr => ({
      id: `dac:${tr.id}`,
      file_path: tr.filePath,
      title: tr.title,
      artist: tr.artist,
      album: tr.album,
      duration: tr.duration,
      bitrate: tr.bitrate,
      artwork_url: tr.artworkKey ? artworks[tr.artworkKey] : null,
    }))
    playQueue(normalized, startIndex, { type: 'dac', name: activeFolder || scan?.tree?.name || 'DAC' })
  }

  const toggleSelectPath = (rel) => {
    setSelectedPaths(prev => {
      const next = new Set(prev)
      if (next.has(rel)) next.delete(rel)
      else next.add(rel)
      return next
    })
  }

  const toggleSelectAllVisible = () => {
    setSelectedPaths(prev => {
      const all = visibleTracks.length > 0 && visibleTracks.every(t => prev.has(t.relativePath))
      const next = new Set(prev)
      if (all) visibleTracks.forEach(t => next.delete(t.relativePath))
      else visibleTracks.forEach(t => next.add(t.relativePath))
      return next
    })
  }

  const openTagEditor = (track) => {
    setEditingTrack(track)
    setTagDraft({
      title: track.title || '',
      artist: track.artist || '',
      album: track.album || '',
      albumArtist: track.albumArtist || '',
      trackNo: track.trackNo || '',
      year: track.year || '',
      genre: track.genre || '',
    })
  }

  const saveTags = async () => {
    if (!editingTrack) return
    const res = await api.dacEditTags({ rootPath: config.rootPath, relativePath: editingTrack.relativePath, patch: tagDraft })
    if (res?.error) { showToast(res.error); return }
    showToast(`Saved tags for ${editingTrack.fileName}`)
    setEditingTrack(null)
    await runScan(config.rootPath)
  }

  const confirmRename = async () => {
    if (!renameModal?.from || !renameModal?.to) return
    const res = await api.dacRename({ rootPath: config.rootPath, from: renameModal.from, to: renameModal.to })
    if (res?.error) { showToast(res.error); return }
    showToast(`Renamed to ${res.to}`)
    if (activeFolder === renameModal.from) setActiveFolder(res.to)
    setRenameModal(null)
    await runScan(config.rootPath)
  }

  const deletePaths = async (paths) => {
    if (!paths.length) return
    if (!window.confirm(`Delete ${paths.length} item(s) from the DAC?`)) return
    const res = await api.dacDelete({ rootPath: config.rootPath, paths, useTrash: true })
    if (res?.error) { showToast(res.error); return }
    showToast(`Removed ${res.removed?.length || 0} item(s)${res.failed?.length ? `, ${res.failed.length} failed` : ''}`)
    if (inspectedTrack && paths.includes(inspectedTrack.relativePath)) setInspectedTrack(null)
    if (paths.includes(activeFolder)) setActiveFolder('')
    await runScan(config.rootPath)
  }

  const handleCreateFolder = async () => {
    const clean = newFolderName.trim()
    if (!clean) return
    const target = activeFolder ? `${activeFolder}/${clean}` : clean
    const res = await api.dacCreateFolder({ rootPath: config.rootPath, relativeDir: target })
    if (res?.error) { showToast(res.error); return }
    showToast(`Created folder ${res.relativePath}`)
    setNewFolderName('')
    setNewFolderOpen(false)
    await runScan(config.rootPath)
  }

  const handlePruneEmpty = async (dryRun) => {
    const res = await api.dacPruneEmpty({ rootPath: config.rootPath, dryRun })
    if (res?.error) { showToast(res.error); return }
    if (dryRun) setPrunePreview(res.removed || [])
    else {
      showToast(`Removed ${res.removed?.length || 0} empty folder(s)`)
      setPrunePreview(null)
      await runScan(config.rootPath)
    }
  }

  const previewReorganize = async () => {
    if (!scan?.tracks?.length) return
    await api.dacSetConfig({ template })
    const plan = await api.dacPlanReorganize({ rootPath: config.rootPath, tracks: scan.tracks, template })
    if (plan?.error) { showToast(plan.error); return }
    setReorgPlan(plan)
  }

  const executeReorganize = async () => {
    if (!reorgPlan?.operations?.length) return
    setReorgBusy(true)
    const res = await api.dacApplyReorganize({ rootPath: config.rootPath, operations: reorgPlan.operations, pruneEmpty: true })
    setReorgBusy(false)
    if (res?.error) { showToast(res.error); return }
    showToast(`Moved ${res.moved?.length || 0} file(s), pruned ${res.pruned?.length || 0} empty folder(s)`)
    setReorgPlan(null)
    await runScan(config.rootPath)
  }

  const submitExportPlaylist = async () => {
    if (!playlistModal) return
    const res = await api.dacExportPlaylist({
      rootPath: config.rootPath,
      name: playlistModal.name,
      format: playlistModal.format,
      separator: playlistModal.separator,
      playlistDir: playlistModal.playlistDir,
      tracks: playlistModal.tracks,
    })
    if (res?.error) { showToast(res.error); return }
    showToast(`Saved DAC playlist ${res.relativePath} (${res.count} tracks)`)
    setPlaylistModal(null)
  }

  // ---- Spotify OAuth PKCE actions ----
  const handleSpotifyConnect = async () => {
    if (!spClientId.trim()) { showToast('Enter your Spotify Developer Client ID first.'); return }
    setSpConnecting(true)
    const res = await api.spotifyOauthConnect({ clientId: spClientId.trim(), port: Number(spPort) || 8989 })
    setSpConnecting(false)
    if (res?.error) { showToast(res.error); return }
    setSpStatus(res)
    showToast(`Connected to Spotify as ${res.profile?.displayName || 'user'}`)
  }

  const handleSpotifyDisconnect = async () => {
    const res = await api.spotifyOauthDisconnect()
    setSpStatus(res)
    setSpTracks([])
    setSpPlaylists([])
    setSpAlbums([])
    setSpSelectedIds(new Set())
    showToast('Disconnected Spotify OAuth session')
  }

  const loadSpotifyLiked = async () => {
    setSpLoading(true); setSpLoadProgress(null)
    const res = await api.spotifyOauthLikedSongs({ maxTracks: 5000 })
    setSpLoading(false); setSpLoadProgress(null)
    if (res?.error) { showToast(res.error); return }
    setSpTracks(res.tracks || [])
    setSpStats(res.stats || { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 })
    setSpSelectedIds(new Set())
    setSpPage(0)
  }

  const loadSpotifyPlaylists = async () => {
    setSpLoading(true)
    const res = await api.spotifyOauthPlaylists()
    setSpLoading(false)
    if (res?.error) { showToast(res.error); return }
    setSpPlaylists(res.playlists || [])
  }

  const openSpotifyPlaylist = async (pl) => {
    setSpActivePlaylist(pl)
    setSpLoading(true)
    const res = await api.spotifyOauthPlaylistTracks(pl.id)
    setSpLoading(false)
    if (res?.error) { showToast(res.error); return }
    setSpTracks(res.tracks || [])
    setSpStats(res.stats || { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 })
    setSpSelectedIds(new Set())
    setSpPage(0)
  }

  const loadSpotifyAlbums = async () => {
    setSpLoading(true)
    const res = await api.spotifyOauthSavedAlbums()
    setSpLoading(false)
    if (res?.error) { showToast(res.error); return }
    setSpAlbums(res.albums || [])
  }

  const openSpotifyAlbum = async (album) => {
    setSpActivePlaylist({ id: album.id, name: `${album.artist} — ${album.name}` })
    const res = await api.spotifyOauthRematch(album.tracks || [])
    setSpTracks(res.tracks || [])
    setSpStats(res.stats || { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 })
    setSpSelectedIds(new Set())
    setSpPage(0)
  }

  const runSpotifySearch = async (e) => {
    e?.preventDefault()
    if (!spSearchQuery.trim()) return
    setSpLoading(true)
    const res = await api.spotifyOauthSearch(spSearchQuery.trim())
    setSpLoading(false)
    if (res?.error) { showToast(res.error); return }
    setSpActivePlaylist({ id: 'search', name: `Search: "${spSearchQuery.trim()}"` })
    setSpTracks(res.tracks || [])
    setSpStats(res.stats || { total: 0, onDac: 0, inLocalOnly: 0, missing: 0 })
    setSpSelectedIds(new Set())
    setSpPage(0)
  }

  const filteredSpotifyTracks = useMemo(() => {
    const q = spFilterText.trim().toLowerCase()
    return spTracks.filter(tr => {
      if (spStatusFilter !== 'all' && tr.matchStatus !== spStatusFilter) return false
      if (!q) return true
      return tr.title.toLowerCase().includes(q) || tr.artist.toLowerCase().includes(q) || tr.album.toLowerCase().includes(q)
    })
  }, [spTracks, spStatusFilter, spFilterText])

  const spTotalPages = Math.max(1, Math.ceil(filteredSpotifyTracks.length / PAGE_SIZE))
  const visibleSpotifyTracks = useMemo(() => {
    const p = Math.min(spPage, spTotalPages - 1)
    return filteredSpotifyTracks.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE)
  }, [filteredSpotifyTracks, spPage, spTotalPages])

  const selectedSpotifyTracks = useMemo(() => {
    if (!spSelectedIds.size) return filteredSpotifyTracks
    return filteredSpotifyTracks.filter(t => spSelectedIds.has(t.id))
  }, [filteredSpotifyTracks, spSelectedIds])

  const previewSyncToDac = async () => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    const localMatches = selectedSpotifyTracks
      .filter(t => t.localMatch?.file_path)
      .map(t => ({
        ...t.localMatch,
        genre: t.localMatch.genre || '',
      }))
    if (!localMatches.length) {
      showToast('No owned local library files in selection. Use Lossless Stores or Import ZIP to add new lossless files.')
      return
    }
    await openSmartPlacement(localMatches, {
      playlistName: spActivePlaylist?.name || 'Spotify Sync',
    })
  }

  const executeSyncToDac = async () => {
    if (!syncPlan?.operations?.length) return
    setSyncBusy(true); setSyncProgress(null)
    const res = await api.dacApplySyncLocal({ rootPath: config.rootPath, operations: syncPlan.operations })
    setSyncBusy(false); setSyncProgress(null)
    if (res?.error) { showToast(res.error); return }
    showToast(`Copied ${res.copied?.length || 0} local track(s) to DAC${res.failed?.length ? `, ${res.failed.length} failed` : ''}`)
    setSyncPlan(null)
    await runScan(config.rootPath)
  }

  const openBuyLinks = async (track) => {
    setBuyLinksTrack(track)
    const res = await api.spotifyOauthBuyLinks({ artist: track.artist, title: track.title })
    setBuyLinks(res?.links || [])
  }

  const summary = scan?.summary
  const capacityTotal = summary?.capacityTotalBytes || ((summary?.usedBytes || 0) + (summary?.freeBytes || 0))
  const usedPct = capacityTotal > 0 ? Math.min(100, Math.round(((summary?.usedBytes || 0) / capacityTotal) * 100)) : 0

  return (
    <div className="flex flex-col min-h-full p-4 pb-10 space-y-3">
      {/* Top Hardware Device Strip (sharp edges, dynamic wrap) */}
      <header className="border border-border bg-surface rounded-[4px] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[3px] border border-accent/40 bg-accent/15 text-accent">
              <HardDrive size={16} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-semibold text-text">DAC / DAP Workspace</h1>
                {summary && (
                  <span className="rounded-[2px] border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted tabular-nums">
                    {summary.totalTracks} tracks · {(summary.qualityCounts?.hires || 0) + (summary.qualityCounts?.lossless || 0)} lossless · {formatBytes(summary.totalBytes)}
                  </span>
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-muted">{config.rootPath || 'Select a mounted DAC / DAP drive or folder to begin'}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {capacityTotal > 0 && (
              <div className="hidden sm:flex items-center gap-2 mr-1 border border-border bg-elevated px-2 py-1 rounded-[3px] text-[11px] text-muted tabular-nums">
                <div className="h-1.5 w-20 bg-base overflow-hidden rounded-[1px]">
                  <div className="h-full bg-accent" style={{ width: `${usedPct}%` }} />
                </div>
                <span>{formatBytes(summary.freeBytes)} free</span>
              </div>
            )}
            <button type="button" onClick={refreshDevices}
              className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2.5 py-1.5 text-xs text-muted hover:text-text">
              <RefreshCw size={12} /> Drives
            </button>
            <button type="button" onClick={handleImportZip} disabled={!config.rootPath}
              className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2.5 py-1.5 text-xs text-text hover:bg-card disabled:opacity-40">
              <Upload size={12} /> Import ZIP
            </button>
            <button type="button" onClick={browseRoot}
              className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2.5 py-1.5 text-xs text-text hover:bg-card">
              <Folder size={12} /> Open Folder
            </button>
            <button type="button" disabled={!config.rootPath || scanning} onClick={() => runScan(config.rootPath)}
              className="inline-flex items-center gap-1 rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">
              <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
              {scanning ? (scanProgress ? `${scanProgress.done}/${scanProgress.total}` : 'Scanning…') : 'Rescan'}
            </button>
          </div>
        </div>

        {/* Detected removable devices + Primary Section Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
          <div className="flex flex-wrap items-center gap-1">
            {[
              ['library', `DAC Library (${scan?.tracks?.length || 0})`],
              ['reorganize', 'Reorganize'],
              ['duplicates', `Duplicates (${scan?.duplicates?.length || 0})`],
              ['spotify', 'Spotify Sync'],
            ].map(([id, label]) => (
              <button key={id} type="button" onClick={() => setSection(id)}
                className={`rounded-[3px] border px-2.5 py-1 text-xs font-medium ${
                  section === id
                    ? 'border-accent/60 bg-accent/15 text-accent'
                    : 'border-transparent text-muted hover:bg-elevated hover:text-text'
                }`}>
                {label}
              </button>
            ))}
          </div>

          {(devices.length > 0 || config.recentPaths?.length > 0) && (
            <div className="flex flex-wrap items-center gap-1">
              {devices.map(dev => (
                <button key={dev.path} type="button" onClick={() => selectRoot(dev.path)}
                  className={`inline-flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[11px] ${
                    config.rootPath === dev.path ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-elevated text-muted hover:text-text'
                  }`}>
                  <HardDrive size={10} />
                  <span>{dev.name}</span>
                  {dev.freeBytes > 0 && <span className="opacity-70">({formatBytes(dev.freeBytes)})</span>}
                </button>
              ))}
              {config.recentPaths?.filter(p => !devices.some(d => d.path === p)).slice(0, 2).map(recent => (
                <button key={recent} type="button" onClick={() => selectRoot(recent)}
                  className={`rounded-[3px] border px-2 py-0.5 font-mono text-[11px] ${
                    config.rootPath === recent ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-base text-muted hover:text-text'
                  }`}>
                  {recent.split('/').pop() || recent}
                </button>
              ))}
            </div>
          )}
        </div>
        {error && <p className="text-xs text-red-400" role="alert">{error}</p>}
      </header>

      {/* SECTION 1: ADAPTIVE TWO-PANE DAC LIBRARY (Folders Pane + Dynamic Visual Browser) */}
      {section === 'library' && (
        !scan ? (
          <div className="flex flex-col items-center justify-center rounded-[4px] border border-border bg-surface py-16 text-center space-y-3">
            <HardDrive size={28} className="text-accent" />
            <div>
              <p className="text-sm font-medium text-text">No DAC / DAP Storage Loaded</p>
              <p className="text-xs text-muted mt-1">Plug in your portable player or pick a folder above to browse albums, folders, artwork, and hi-res audio tags.</p>
            </div>
            <button type="button" onClick={browseRoot} className="rounded-[3px] bg-accent px-4 py-1.5 text-xs font-semibold text-slate-950">
              Select DAC Folder
            </button>
          </div>
        ) : (
          <div className={`grid gap-3 items-start ${showFolderPane ? 'grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)]' : 'grid-cols-1'}`}>
            {/* LEFT SUPPORTING PANE: Always-visible Folder Hierarchy */}
            {showFolderPane && (
              <aside className="rounded-[4px] border border-border bg-surface flex flex-col max-h-[calc(100vh-230px)]">
                <div className="flex items-center justify-between border-b border-border px-2.5 py-2">
                  <span className="text-[11px] font-display uppercase tracking-wider text-muted">Folders ({summary?.totalFolders || 0})</span>
                  <div className="flex items-center gap-1">
                    <button type="button" title="New folder" onClick={() => setNewFolderOpen(v => !v)}
                      className="rounded-[2px] p-1 text-muted hover:bg-elevated hover:text-text"><FolderPlus size={13} /></button>
                    <button type="button" title="Find empty folders" onClick={() => handlePruneEmpty(true)}
                      className="rounded-[2px] px-1.5 py-0.5 text-[10px] text-muted hover:bg-elevated hover:text-text">Prune</button>
                  </div>
                </div>

                {newFolderOpen && (
                  <div className="flex gap-1 border-b border-border bg-elevated/60 p-2">
                    <input autoFocus value={newFolderName} onChange={e => setNewFolderName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleCreateFolder(); if (e.key === 'Escape') setNewFolderOpen(false) }}
                      placeholder={activeFolder ? `Inside ${activeFolder.split('/').pop()}…` : 'New folder…'}
                      className="min-w-0 flex-1 rounded-[2px] border border-border bg-base px-2 py-1 text-xs text-text outline-none focus:border-accent" />
                    <button type="button" onClick={handleCreateFolder}
                      className="rounded-[2px] bg-accent px-2 py-1 text-[11px] font-semibold text-slate-950">Add</button>
                  </div>
                )}

                {prunePreview && (
                  <div className="border-b border-border bg-elevated p-2 text-[11px] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-text">{prunePreview.length} empty folder(s)</span>
                      <button type="button" onClick={() => setPrunePreview(null)} className="text-muted hover:text-text"><X size={12} /></button>
                    </div>
                    {prunePreview.length > 0 && (
                      <button type="button" onClick={() => handlePruneEmpty(false)}
                        className="w-full rounded-[2px] border border-red-500/40 bg-red-500/15 py-1 text-red-300">Remove All Empty</button>
                    )}
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-1.5">
                  <FolderTreeItem
                    node={scan.tree}
                    artworks={artworks}
                    activeFolder={activeFolder}
                    onSelect={(rel) => { setActiveFolder(rel); setPage(0) }}
                    onRename={(rel) => setRenameModal({ from: rel, to: rel })}
                    onDelete={(rel) => deletePaths([rel])}
                  />
                </div>
              </aside>
            )}

            {/* RIGHT MAIN PANE: Breadcrumbs, Subfolder/Album Art Grid, Track List & Detail Inspector */}
            <div className="min-w-0 space-y-3">
              {/* Breadcrumb + Search + View Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-border bg-surface px-3 py-2">
                <div className="flex items-center gap-1 min-w-0 text-xs overflow-x-auto">
                  <button type="button" onClick={() => setShowFolderPane(v => !v)} title="Toggle folder pane"
                    className={`mr-1 rounded-[2px] border p-1 ${showFolderPane ? 'border-accent/50 bg-accent/10 text-accent' : 'border-border text-muted hover:text-text'}`}>
                    <PanelLeft size={13} />
                  </button>
                  <button type="button" onClick={() => { setActiveFolder(''); setPage(0) }}
                    className={`shrink-0 font-medium ${!activeFolder ? 'text-accent' : 'text-muted hover:text-text'}`}>
                    {scan.tree?.name || 'DAC'}
                  </button>
                  {breadcrumbs.map((crumb, idx) => (
                    <React.Fragment key={crumb.path}>
                      <ChevronRight size={12} className="shrink-0 text-muted/60" />
                      <button type="button" onClick={() => { setActiveFolder(crumb.path); setPage(0) }}
                        className={`shrink-0 truncate max-w-[160px] ${idx === breadcrumbs.length - 1 ? 'font-medium text-accent' : 'text-muted hover:text-text'}`}>
                        {crumb.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-1.5 rounded-[3px] border border-border bg-base px-2 py-1">
                    <Search size={12} className="text-muted" />
                    <input value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}
                      placeholder="Filter tracks…"
                      className="w-36 sm:w-44 bg-transparent text-xs text-text outline-none placeholder:text-muted" />
                    {query && <button type="button" onClick={() => setQuery('')} className="text-muted hover:text-text"><X size={11} /></button>}
                  </div>
                  <select value={tierFilter} onChange={e => { setTierFilter(e.target.value); setPage(0) }}
                    className="rounded-[3px] border border-border bg-base px-2 py-1 text-xs text-text outline-none">
                    <option value="all">All tiers</option>
                    <option value="hires">Hi-Res</option>
                    <option value="lossless">Lossless</option>
                    <option value="high">High</option>
                    <option value="low">Low</option>
                  </select>
                  <div className="flex rounded-[3px] border border-border bg-base p-0.5">
                    <button type="button" title="Grouped folder tree" onClick={() => setLayoutMode('tree')}
                      className={`rounded-[2px] p-1 ${layoutMode === 'tree' ? 'bg-accent text-slate-950' : 'text-muted hover:text-text'}`}><LayoutGrid size={12} /></button>
                    <button type="button" title="Flat track list" onClick={() => setLayoutMode('list')}
                      className={`rounded-[2px] p-1 ${layoutMode === 'list' ? 'bg-accent text-slate-950' : 'text-muted hover:text-text'}`}><List size={12} /></button>
                  </div>
                  <button type="button" disabled={!filteredTracks.length}
                    onClick={() => setPlaylistModal({
                      name: activeFolder ? activeFolder.split('/').pop() : 'DAC Playlist',
                      format: 'm3u8',
                      separator: '/',
                      playlistDir: 'Playlists',
                      tracks: selectedPaths.size ? filteredTracks.filter(t => selectedPaths.has(t.relativePath)) : filteredTracks,
                    })}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2 py-1 text-xs text-text hover:bg-card disabled:opacity-40">
                    <ListMusic size={12} /> M3U ({selectedPaths.size || filteredTracks.length})
                  </button>
                  {selectedPaths.size > 0 && (
                    <button type="button" onClick={() => deletePaths([...selectedPaths])}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-red-500/40 bg-red-500/15 px-2 py-1 text-xs text-red-300">
                      <Trash2 size={12} /> {selectedPaths.size}
                    </button>
                  )}
                </div>
              </div>

              {/* Subfolder / Album Artwork Cards */}
              {layoutMode === 'tree' && !query && childFolders.length > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                  {childFolders.map(folder => {
                    const thumb = folder.artworkKey ? artworks[folder.artworkKey] : null
                    const qBadge = folderQualityMap.get(folder.relativePath)
                    return (
                      <div key={folder.relativePath}
                        onClick={() => { setActiveFolder(folder.relativePath); setPage(0) }}
                        className="group flex items-center gap-2.5 rounded-[4px] border border-border bg-surface p-2 cursor-pointer hover:border-accent/50 hover:bg-elevated">
                        <CoverThumb src={thumb} label={folder.name} size={48} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-text group-hover:text-accent">{folder.name}</div>
                          <div className="text-[11px] text-muted tabular-nums">
                            {folder.trackCount} {folder.trackCount === 1 ? 'track' : 'tracks'} · {formatBytes(folder.totalBytes)}
                          </div>
                          {qBadge && (
                            <span className={`mt-1 inline-block rounded-[2px] border px-1 py-px font-mono text-[9px] ${tierBadgeClass(qBadge.tier)}`}>
                              {qBadge.label}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Selected Track Detail / Action Inspector Bar */}
              {inspectedTrack && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-accent/40 bg-elevated p-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <CoverThumb src={inspectedTrack.artworkKey ? artworks[inspectedTrack.artworkKey] : null} label={inspectedTrack.album || inspectedTrack.title} size={48} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-text">{inspectedTrack.title}</span>
                        <span className={`rounded-[2px] border px-1.5 py-px font-mono text-[10px] ${tierBadgeClass(inspectedTrack.qualityTier)}`}>{inspectedTrack.qualityLabel}</span>
                      </div>
                      <p className="truncate text-[11px] text-muted">{inspectedTrack.artist} — {inspectedTrack.album}{inspectedTrack.year ? ` (${inspectedTrack.year})` : ''}</p>
                      <p className="truncate font-mono text-[10px] text-muted/80">{inspectedTrack.relativePath} · {formatBytes(inspectedTrack.size)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button type="button" onClick={() => playDacTracks([inspectedTrack], 0)}
                      className="inline-flex items-center gap-1 rounded-[3px] bg-accent px-2.5 py-1 text-xs font-semibold text-slate-950">
                      <Play size={11} fill="currentColor" /> Play
                    </button>
                    <button type="button" onClick={() => openTagEditor(inspectedTrack)}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-surface px-2 py-1 text-xs text-text hover:bg-card">
                      <Pencil size={11} /> Tags
                    </button>
                    <button type="button" onClick={() => setRenameModal({ from: inspectedTrack.relativePath, to: inspectedTrack.relativePath })}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-surface px-2 py-1 text-xs text-text hover:bg-card">
                      <Folder size={11} /> Move
                    </button>
                    <button type="button" onClick={() => deletePaths([inspectedTrack.relativePath])}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs text-red-300">
                      <Trash2 size={11} /> Delete
                    </button>
                    <button type="button" onClick={() => setInspectedTrack(null)} className="p-1 text-muted hover:text-text"><X size={13} /></button>
                  </div>
                </div>
              )}

              {/* Tracks Browser: Grouped Folder Tree (default) OR Flat Table */}
              {layoutMode === 'tree' ? (
                <div className="space-y-2">
                  {groupedTracks.map(([folderKey, groupItems]) => {
                    const isCollapsed = collapsedGroups.has(folderKey)
                    const folderArt = groupItems.find(t => t.artworkKey)?.artworkKey
                    const groupBytes = groupItems.reduce((sum, t) => sum + (t.size || 0), 0)
                    return (
                      <div key={folderKey || '__root__'} className="rounded-[4px] border border-border bg-surface overflow-hidden">
                        <div
                          onClick={() => toggleGroupCollapse(folderKey)}
                          className="flex items-center justify-between gap-2 bg-elevated/80 px-3 py-2 cursor-pointer hover:bg-elevated"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] text-muted w-3">{isCollapsed ? '▸' : '▾'}</span>
                            <CoverThumb src={folderArt ? artworks[folderArt] : null} label={folderKey || scan.tree?.name} size={26} />
                            <span className="truncate text-xs font-semibold text-text">
                              {folderKey || `${scan.tree?.name || 'DAC'} (Root)`}
                            </span>
                            <span className="shrink-0 rounded-[2px] border border-border bg-base px-1.5 py-px font-mono text-[10px] text-muted tabular-nums">
                              {groupItems.length} {groupItems.length === 1 ? 'track' : 'tracks'} · {formatBytes(groupBytes)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
                            <button type="button" onClick={() => playDacTracks(groupItems, 0)}
                              className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-surface px-2 py-0.5 text-[11px] text-text hover:border-accent hover:text-accent">
                              <Play size={10} fill="currentColor" /> Play
                            </button>
                            {folderKey && (
                              <button type="button" onClick={() => { setActiveFolder(folderKey); setPage(0) }}
                                className="rounded-[2px] border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-text">
                                Open
                              </button>
                            )}
                          </div>
                        </div>

                        {!isCollapsed && (
                          <div className="divide-y divide-border/50">
                            {groupItems.map((tr, idx) => {
                              const art = tr.artworkKey ? artworks[tr.artworkKey] : null
                              const isInspected = inspectedTrack?.relativePath === tr.relativePath
                              return (
                                <div key={tr.relativePath}
                                  onClick={() => setInspectedTrack(tr)}
                                  className={`group flex items-center gap-2.5 pl-7 pr-3 py-1.5 text-xs cursor-pointer ${isInspected ? 'bg-accent/10' : 'hover:bg-elevated/50'}`}>
                                  <div onClick={e => e.stopPropagation()}>
                                    <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                                      checked={selectedPaths.has(tr.relativePath)}
                                      onChange={() => toggleSelectPath(tr.relativePath)} />
                                  </div>
                                  <div className="relative shrink-0" onClick={e => { e.stopPropagation(); playDacTracks(groupItems, idx) }}>
                                    <CoverThumb src={art} label={tr.album || tr.artist || tr.title} size={32} />
                                    <span className="absolute inset-0 hidden group-hover:flex items-center justify-center bg-black/65 rounded-[3px] text-accent">
                                      <Play size={12} fill="currentColor" />
                                    </span>
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate font-medium text-text">{tr.title}</div>
                                    <div className="truncate text-[11px] text-muted">{tr.artist}{tr.album ? ` · ${tr.album}` : ''}</div>
                                  </div>
                                  <span className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>
                                    {tr.qualityLabel}
                                  </span>
                                  <span className="hidden sm:inline shrink-0 w-10 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</span>
                                  <span className="hidden md:inline shrink-0 w-16 text-right tabular-nums text-muted">{formatBytes(tr.size)}</span>
                                  <div className="flex items-center gap-0.5 shrink-0" onClick={e => e.stopPropagation()}>
                                    <button type="button" title="Edit tags" onClick={() => openTagEditor(tr)}
                                      className="rounded-[2px] p-1 text-muted hover:bg-card hover:text-text"><Pencil size={12} /></button>
                                    <button type="button" title="Rename / move" onClick={() => setRenameModal({ from: tr.relativePath, to: tr.relativePath })}
                                      className="rounded-[2px] p-1 text-muted hover:bg-card hover:text-text"><Folder size={12} /></button>
                                    <button type="button" title="Delete" onClick={() => deletePaths([tr.relativePath])}
                                      className="rounded-[2px] p-1 text-muted hover:bg-card hover:text-red-400"><Trash2 size={12} /></button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {!groupedTracks.length && (
                    <div className="rounded-[4px] border border-border bg-surface py-10 text-center text-xs text-muted">No matching tracks in this folder.</div>
                  )}
                </div>
              ) : (
              <div className="overflow-x-auto rounded-[4px] border border-border bg-surface">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-border bg-elevated text-[10px] font-display uppercase tracking-wider text-muted">
                    <tr>
                      <th className="w-8 px-2.5 py-2">
                        <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                          checked={visibleTracks.length > 0 && visibleTracks.every(t => selectedPaths.has(t.relativePath))}
                          onChange={toggleSelectAllVisible} />
                      </th>
                      <th className="px-2 py-2">Track</th>
                      <th className="hidden md:table-cell px-2 py-2">Album / Folder</th>
                      <th className="px-2 py-2">Audio Spec</th>
                      <th className="px-2 py-2 text-right">Time</th>
                      <th className="hidden sm:table-cell px-2 py-2 text-right">Size</th>
                      <th className="px-2.5 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {visibleTracks.map((tr, idx) => {
                      const art = tr.artworkKey ? artworks[tr.artworkKey] : null
                      const isInspected = inspectedTrack?.relativePath === tr.relativePath
                      return (
                        <tr key={tr.relativePath}
                          onClick={() => setInspectedTrack(tr)}
                          className={`group cursor-pointer ${isInspected ? 'bg-accent/10' : 'hover:bg-elevated/70'}`}>
                          <td className="px-2.5 py-1.5" onClick={e => e.stopPropagation()}>
                            <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                              checked={selectedPaths.has(tr.relativePath)}
                              onChange={() => toggleSelectPath(tr.relativePath)} />
                          </td>
                          <td className="max-w-[280px] px-2 py-1.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="relative shrink-0" onClick={e => { e.stopPropagation(); playDacTracks(visibleTracks, idx) }}>
                                <CoverThumb src={art} label={tr.album || tr.artist || tr.title} size={34} />
                                <span className="absolute inset-0 hidden group-hover:flex items-center justify-center bg-black/65 rounded-[3px] text-accent">
                                  <Play size={13} fill="currentColor" />
                                </span>
                              </div>
                              <div className="min-w-0">
                                <div className="truncate font-medium text-text">{tr.title}</div>
                                <div className="truncate text-[11px] text-muted">{tr.artist}</div>
                              </div>
                            </div>
                          </td>
                          <td className="hidden md:table-cell max-w-[200px] px-2 py-1.5">
                            <div className="truncate text-text/90">{tr.album}</div>
                            <div className="truncate font-mono text-[10px] text-muted/80">{tr.folder || '/'}</div>
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5">
                            <span className={`inline-block rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>
                              {tr.qualityLabel}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</td>
                          <td className="hidden sm:table-cell whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-muted">{formatBytes(tr.size)}</td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right" onClick={e => e.stopPropagation()}>
                            <button type="button" title="Edit tags" onClick={() => openTagEditor(tr)}
                              className="mr-1 rounded-[2px] p-1 text-muted hover:bg-card hover:text-text"><Pencil size={12} /></button>
                            <button type="button" title="Rename / move" onClick={() => setRenameModal({ from: tr.relativePath, to: tr.relativePath })}
                              className="mr-1 rounded-[2px] p-1 text-muted hover:bg-card hover:text-text"><Folder size={12} /></button>
                            <button type="button" title="Delete" onClick={() => deletePaths([tr.relativePath])}
                              className="rounded-[2px] p-1 text-muted hover:bg-card hover:text-red-400"><Trash2 size={12} /></button>
                          </td>
                        </tr>
                      )
                    })}
                    {!visibleTracks.length && (
                      <tr><td colSpan={7} className="py-10 text-center text-muted">No matching tracks in this folder.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              )}

              {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filteredTracks.length)} of {filteredTracks.length}</span>
                  <div className="flex gap-1">
                    <button type="button" disabled={page <= 0} onClick={() => setPage(p => Math.max(0, p - 1))}
                      className="rounded-[3px] border border-border bg-surface px-2.5 py-1 hover:text-text disabled:opacity-40">Prev</button>
                    <span className="px-2 py-1 tabular-nums">{page + 1} / {totalPages}</span>
                    <button type="button" disabled={page >= totalPages - 1} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                      className="rounded-[3px] border border-border bg-surface px-2.5 py-1 hover:text-text disabled:opacity-40">Next</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      )}

      {/* SECTION 2: REORGANIZE STRUCTURE */}
      {section === 'reorganize' && (
        <div className="space-y-3">
          <div className="rounded-[4px] border border-border bg-surface p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs text-emerald-300">
              <ShieldCheck size={14} />
              <span>FAT32/exFAT-safe filenames · Strict DAC root confinement · Mandatory dry-run preview before moving any file</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(config.presets || []).map(p => (
                <button key={p.id} type="button" onClick={() => { setTemplate(p.template); setReorgPlan(null) }}
                  className={`rounded-[3px] border px-2 py-1 text-[11px] ${template === p.template ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-elevated text-muted hover:text-text'}`}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={template} onChange={e => { setTemplate(e.target.value); setReorgPlan(null) }}
                className="flex-1 min-w-[260px] rounded-[3px] border border-border bg-base px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent"
                placeholder="{artist}/{album}/{track} - {title}" />
              <button type="button" disabled={!scan?.tracks?.length} onClick={previewReorganize}
                className="inline-flex items-center gap-1.5 rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">
                <Wand2 size={13} /> Preview Changes (Dry Run)
              </button>
            </div>
            <p className="text-[11px] text-muted">
              Tokens: <code className="text-text">{'{artist}'}</code>, <code className="text-text">{'{album_artist}'}</code>, <code className="text-text">{'{album}'}</code>, <code className="text-text">{'{track}'}</code>, <code className="text-text">{'{disc}'}</code>, <code className="text-text">{'{title}'}</code>, <code className="text-text">{'{year}'}</code>, <code className="text-text">{'{genre}'}</code>, <code className="text-text">{'{format}'}</code>
            </p>
          </div>

          {reorgPlan && (
            <div className="space-y-2 rounded-[4px] border border-border bg-surface p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-text">
                  <strong>{reorgPlan.operations.length}</strong> file(s) will move · <strong>{reorgPlan.unchanged}</strong> already match
                </span>
                {reorgPlan.operations.length > 0 && (
                  <button type="button" disabled={reorgBusy} onClick={executeReorganize}
                    className="inline-flex items-center gap-1.5 rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50">
                    <Check size={13} /> {reorgBusy ? 'Moving files…' : `Apply ${reorgPlan.operations.length} Move(s)`}
                  </button>
                )}
              </div>
              {reorgPlan.operations.length > 0 && (
                <div className="max-h-80 overflow-y-auto rounded-[3px] border border-border">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="bg-elevated text-muted">
                      <tr><th className="px-2.5 py-1.5">Current Path</th><th className="px-2.5 py-1.5">New Path</th></tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {reorgPlan.operations.slice(0, 200).map(op => (
                        <tr key={op.relativeFrom}>
                          <td className="px-2.5 py-1.5 text-muted">{op.relativeFrom}</td>
                          <td className="px-2.5 py-1.5 text-emerald-300">{op.relativeTo}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: DUPLICATES */}
      {section === 'duplicates' && (
        <div className="space-y-2.5">
          {!scan?.duplicates?.length ? (
            <p className="rounded-[4px] border border-border bg-surface py-12 text-center text-xs text-muted">No duplicate tracks detected on the DAC.</p>
          ) : (
            scan.duplicates.map(group => (
              <div key={group.key} className="rounded-[4px] border border-border bg-surface p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2.5">
                    <CoverThumb src={group.tracks[0]?.artworkKey ? artworks[group.tracks[0].artworkKey] : null} label={group.title} size={32} />
                    <div>
                      <span className="font-semibold text-text">{group.title}</span>
                      <span className="text-muted"> — {group.artist}</span>
                    </div>
                  </div>
                  <button type="button"
                    onClick={() => deletePaths(group.tracks.slice(1).map(t => t.relativePath))}
                    className="rounded-[3px] border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] text-red-300 hover:bg-red-500/25">
                    Remove {group.tracks.length - 1} Lower-Quality Copy
                  </button>
                </div>
                <div className="space-y-1">
                  {group.tracks.map((tr, idx) => (
                    <div key={tr.relativePath} className="flex items-center justify-between gap-2 rounded-[2px] bg-base px-2.5 py-1.5 text-[11px]">
                      <div className="min-w-0 flex-1 truncate font-mono text-muted">
                        {idx === 0 && <span className="mr-2 rounded-[2px] bg-emerald-500/20 px-1.5 py-0.5 font-sans text-[10px] text-emerald-300">Keep Best</span>}
                        {tr.relativePath}
                      </div>
                      <span className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>{tr.qualityLabel}</span>
                      <span className="shrink-0 tabular-nums text-muted">{formatBytes(tr.size)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* SECTION 4: SPOTIFY OAUTH PKCE & SYNC */}
      {section === 'spotify' && (
        <div className="space-y-3">
          <div className="rounded-[4px] border border-border bg-surface p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs">
                <p className="font-semibold text-text">Official Spotify Web API (OAuth 2.0 + PKCE)</p>
                <p className="text-muted">Spotifast-style loopback auth — zero client secret, no hidden browser window, read-only library matching.</p>
              </div>
              {spStatus.connected ? (
                <div className="flex items-center gap-2">
                  <span className="rounded-[3px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-xs text-emerald-300">
                    Connected{spStatus.profile?.displayName ? `: ${spStatus.profile.displayName}` : ''}
                  </span>
                  <button type="button" onClick={handleSpotifyDisconnect}
                    className="rounded-[3px] border border-border bg-elevated px-2.5 py-1 text-xs text-muted hover:text-text">Disconnect</button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {spConnecting ? (
                    <button type="button" onClick={() => { api.spotifyOauthCancelConnect(); setSpConnecting(false) }}
                      className="rounded-[3px] border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">Cancel Sign-In</button>
                  ) : (
                    <button type="button" onClick={handleSpotifyConnect} disabled={!spClientId.trim()}
                      className="rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">
                      Sign In with Spotify
                    </button>
                  )}
                </div>
              )}
            </div>

            {!spStatus.connected && (
              <div className="grid gap-2 sm:grid-cols-3 pt-1">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-muted mb-1">Spotify Developer App Client ID</label>
                  <input value={spClientId} onChange={e => setSpClientId(e.target.value)}
                    placeholder="Paste Client ID from developer.spotify.com/dashboard"
                    className="w-full rounded-[3px] border border-border bg-base px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent" />
                </div>
                <div>
                  <label className="block text-[11px] text-muted mb-1">Loopback Redirect URI</label>
                  <div className="flex items-center gap-1">
                    <input readOnly value={`http://127.0.0.1:${spPort}/login`}
                      className="w-full rounded-[3px] border border-border bg-elevated px-2 py-1.5 font-mono text-[11px] text-muted" />
                    <button type="button" title="Copy redirect URI"
                      onClick={() => { navigator.clipboard?.writeText(`http://127.0.0.1:${spPort}/login`); showToast('Copied Redirect URI') }}
                      className="rounded-[3px] border border-border bg-elevated p-1.5 text-muted hover:text-text"><Copy size={12} /></button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {spStatus.connected && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => { setSpSubTab('liked'); void loadSpotifyLiked() }}
                    className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-xs ${spSubTab === 'liked' ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-muted hover:text-text'}`}>
                    <Heart size={12} /> Liked Songs
                  </button>
                  <button type="button" onClick={() => { setSpSubTab('playlists'); void loadSpotifyPlaylists() }}
                    className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-xs ${spSubTab === 'playlists' ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-muted hover:text-text'}`}>
                    <ListMusic size={12} /> Playlists
                  </button>
                  <button type="button" onClick={() => { setSpSubTab('albums'); void loadSpotifyAlbums() }}
                    className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-xs ${spSubTab === 'albums' ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-muted hover:text-text'}`}>
                    <Disc size={12} /> Saved Albums
                  </button>
                  <button type="button" onClick={() => setSpSubTab('search')}
                    className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-xs ${spSubTab === 'search' ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-muted hover:text-text'}`}>
                    <Search size={12} /> Search Spotify
                  </button>
                </div>
                {spLoading && (
                  <span className="text-xs text-muted">
                    {spLoadProgress ? `Loading ${spLoadProgress.loaded} / ${spLoadProgress.total}…` : 'Loading from Spotify…'}
                  </span>
                )}
              </div>

              {spSubTab === 'search' && (
                <form onSubmit={runSpotifySearch} className="flex gap-2">
                  <input value={spSearchQuery} onChange={e => setSpSearchQuery(e.target.value)}
                    placeholder="Search Spotify tracks (e.g. Monkeys Spinning Monkeys)…"
                    className="flex-1 rounded-[3px] border border-border bg-surface px-3 py-1.5 text-xs text-text outline-none focus:border-accent" />
                  <button type="submit" disabled={spLoading || !spSearchQuery.trim()}
                    className="rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">Search</button>
                </form>
              )}

              {spSubTab === 'playlists' && spPlaylists.length > 0 && (
                <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
                  {spPlaylists.map(pl => (
                    <button key={pl.id} type="button" onClick={() => openSpotifyPlaylist(pl)}
                      className={`flex items-center gap-2 rounded-[3px] border p-1.5 text-left text-xs ${spActivePlaylist?.id === pl.id ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-text hover:bg-elevated'}`}>
                      <CoverThumb src={pl.thumbnail} label={pl.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{pl.name}</div>
                        <div className="text-[10px] text-muted tabular-nums">{pl.total} tracks</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {spSubTab === 'albums' && spAlbums.length > 0 && (
                <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
                  {spAlbums.map(al => (
                    <button key={al.id} type="button" onClick={() => openSpotifyAlbum(al)}
                      className={`flex items-center gap-2 rounded-[3px] border p-1.5 text-left text-xs ${spActivePlaylist?.id === al.id ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-text hover:bg-elevated'}`}>
                      <CoverThumb src={al.thumbnail} label={al.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{al.name}</div>
                        <div className="truncate text-[10px] text-muted">{al.artist}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {spTracks.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-border bg-surface p-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1">
                      {[
                        ['all', `All (${spStats.total})`],
                        ['on_dac', `On DAC (${spStats.onDac}${spStats.onDacLossy ? ` · ${spStats.onDacLossy} lossy` : ''})`],
                        ['in_local', `In Local (${spStats.inLocalOnly})`],
                        ['missing', `Missing (${spStats.missing})`],
                      ].map(([key, label]) => (
                        <button key={key} type="button" onClick={() => { setSpStatusFilter(key); setSpPage(0) }}
                          className={`rounded-[3px] border px-2 py-1 text-[11px] ${spStatusFilter === key ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-base text-muted hover:text-text'}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button type="button" onClick={previewSyncToDac}
                        className="inline-flex items-center gap-1.5 rounded-[3px] bg-accent px-2.5 py-1 text-xs font-semibold text-slate-950">
                        <Upload size={12} /> Sync Matched Local → DAC
                      </button>
                      <button type="button" onClick={() => {
                        const onDac = selectedSpotifyTracks.filter(t => t.dacMatch?.relativePath).map(t => ({
                          relativePath: t.dacMatch.relativePath, title: t.title, artist: t.artist, duration: t.duration,
                        }))
                        if (!onDac.length) { showToast('No tracks in selection are on the DAC yet.'); return }
                        setPlaylistModal({ name: spActivePlaylist?.name || 'Spotify Liked on DAC', format: 'm3u8', separator: '/', playlistDir: 'Playlists', tracks: onDac })
                      }}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2 py-1 text-xs text-text hover:bg-card">
                        <ListMusic size={12} /> DAC M3U
                      </button>
                      <button type="button" onClick={async () => {
                        const res = await api.spotifyOauthExportList({ tracks: selectedSpotifyTracks, format: 'csv', suggestedName: spActivePlaylist?.name || 'spotify-liked' })
                        if (res?.ok) showToast(`Exported ${res.count} tracks to CSV`)
                      }}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2 py-1 text-xs text-muted hover:text-text">
                        <FileDown size={12} /> CSV
                      </button>
                      <button type="button" onClick={async () => {
                        const res = await api.spotifyOauthExportList({ tracks: selectedSpotifyTracks, format: 'json', suggestedName: spActivePlaylist?.name || 'spotify-liked' })
                        if (res?.ok) showToast(`Exported ${res.count} tracks to JSON`)
                      }}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2 py-1 text-xs text-muted hover:text-text">
                        <FileDown size={12} /> JSON
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input value={spFilterText} onChange={e => { setSpFilterText(e.target.value); setSpPage(0) }}
                      placeholder="Filter loaded Spotify tracks…"
                      className="flex-1 rounded-[3px] border border-border bg-surface px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent" />
                    <button type="button" onClick={() => setSpSelectedIds(new Set(filteredSpotifyTracks.filter(t => t.matchStatus === 'in_local').map(t => t.id)))}
                      className="rounded-[3px] border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted hover:text-text">
                      Select Local Matches
                    </button>
                    {spSelectedIds.size > 0 && (
                      <button type="button" onClick={() => setSpSelectedIds(new Set())}
                        className="rounded-[3px] border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted hover:text-text">
                        Clear ({spSelectedIds.size})
                      </button>
                    )}
                  </div>

                  <div className="overflow-x-auto rounded-[4px] border border-border bg-surface">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="border-b border-border bg-elevated text-[10px] font-display uppercase tracking-wider text-muted">
                        <tr>
                          <th className="w-8 px-2.5 py-2">
                            <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                              checked={visibleSpotifyTracks.length > 0 && visibleSpotifyTracks.every(t => spSelectedIds.has(t.id))}
                              onChange={() => {
                                const all = visibleSpotifyTracks.every(t => spSelectedIds.has(t.id))
                                setSpSelectedIds(prev => {
                                  const next = new Set(prev)
                                  if (all) visibleSpotifyTracks.forEach(t => next.delete(t.id))
                                  else visibleSpotifyTracks.forEach(t => next.add(t.id))
                                  return next
                                })
                              }} />
                          </th>
                          <th className="px-2 py-2">Track</th>
                          <th className="hidden md:table-cell px-2 py-2">Album</th>
                          <th className="px-2 py-2">Status</th>
                          <th className="px-2 py-2 text-right">Time</th>
                          <th className="px-2.5 py-2 text-right">Stores</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {visibleSpotifyTracks.map(tr => {
                          const badge = matchBadge(tr.matchStatus)
                          return (
                            <tr key={tr.id} className="hover:bg-elevated/60">
                              <td className="px-2.5 py-1.5">
                                <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                                  checked={spSelectedIds.has(tr.id)}
                                  onChange={() => setSpSelectedIds(prev => {
                                    const next = new Set(prev)
                                    if (next.has(tr.id)) next.delete(tr.id)
                                    else next.add(tr.id)
                                    return next
                                  })} />
                              </td>
                              <td className="max-w-[260px] px-2 py-1.5">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <CoverThumb src={tr.artwork} label={tr.album || tr.artist || tr.title} size={34} />
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-text">{tr.title}</div>
                                    <div className="truncate text-[11px] text-muted">{tr.artist}</div>
                                  </div>
                                </div>
                              </td>
                              <td className="hidden md:table-cell max-w-[180px] truncate px-2 py-1.5 text-muted">{tr.album}</td>
                              <td className="whitespace-nowrap px-2 py-1.5">
                                <span className={`inline-block rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                                  tr.dacIsLossy ? 'border-amber-400/50 bg-amber-400/10 text-amber-300' : badge.cls
                                }`}>
                                  {tr.dacIsLossy ? 'On DAC (Lossy)' : badge.label}
                                  {tr.dacMatch?.qualityLabel ? ` · ${tr.dacMatch.qualityLabel}` : ''}
                                  {tr.matchConfidence === 'fuzzy' ? ' ~' : ''}
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</td>
                              <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                                {tr.matchStatus === 'missing' && (
                                  <button type="button" onClick={() => openBuyLinks(tr)}
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-elevated px-2 py-0.5 text-[11px] text-muted hover:text-text">
                                    <ExternalLink size={11} /> Lossless Stores
                                  </button>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>

                  {spTotalPages > 1 && (
                    <div className="flex items-center justify-between text-xs text-muted">
                      <span>Showing {spPage * PAGE_SIZE + 1}–{Math.min((spPage + 1) * PAGE_SIZE, filteredSpotifyTracks.length)} of {filteredSpotifyTracks.length}</span>
                      <div className="flex gap-1">
                        <button type="button" disabled={spPage <= 0} onClick={() => setSpPage(p => Math.max(0, p - 1))}
                          className="rounded-[3px] border border-border bg-surface px-2.5 py-1 hover:text-text disabled:opacity-40">Prev</button>
                        <span className="px-2 py-1 tabular-nums">{spPage + 1} / {spTotalPages}</span>
                        <button type="button" disabled={spPage >= spTotalPages - 1} onClick={() => setSpPage(p => Math.min(spTotalPages - 1, p + 1))}
                          className="rounded-[3px] border border-border bg-surface px-2.5 py-1 hover:text-text disabled:opacity-40">Next</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* INLINE TAG EDITOR MODAL */}
      {editingTrack && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-[4px] border border-border bg-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-text">Edit DAC Track Tags</h2>
              <button type="button" onClick={() => setEditingTrack(null)} className="text-muted hover:text-text"><X size={15} /></button>
            </div>
            <p className="truncate font-mono text-[11px] text-muted">{editingTrack.relativePath}</p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                ['title', 'Title', 'col-span-2'],
                ['artist', 'Artist', 'col-span-2'],
                ['album', 'Album', 'col-span-2'],
                ['albumArtist', 'Album Artist', 'col-span-2'],
                ['trackNo', 'Track #', 'col-span-1'],
                ['year', 'Year', 'col-span-1'],
                ['genre', 'Genre', 'col-span-2'],
              ].map(([field, label, span]) => (
                <label key={field} className={span}>
                  <span className="mb-1 block text-[11px] text-muted">{label}</span>
                  <input value={tagDraft[field] ?? ''} onChange={e => setTagDraft(prev => ({ ...prev, [field]: e.target.value }))}
                    className="w-full rounded-[3px] border border-border bg-base px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent" />
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditingTrack(null)} className="rounded-[3px] border border-border px-3 py-1.5 text-xs text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={saveTags} className="rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950">Write Tags</button>
            </div>
          </div>
        </div>
      )}

      {/* RENAME / MOVE MODAL */}
      {renameModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-[4px] border border-border bg-surface p-4 space-y-3">
            <h2 className="text-sm font-semibold text-text">Rename / Move on DAC</h2>
            <p className="font-mono text-[11px] text-muted">From: {renameModal.from}</p>
            <input value={renameModal.to} onChange={e => setRenameModal(prev => ({ ...prev, to: e.target.value }))}
              className="w-full rounded-[3px] border border-border bg-base px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenameModal(null)} className="rounded-[3px] border border-border px-3 py-1.5 text-xs text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={confirmRename} className="rounded-[3px] bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950">Apply</button>
            </div>
          </div>
        </div>
      )}

      {/* EXPORT DAC PLAYLIST MODAL */}
      {playlistModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-[4px] border border-border bg-surface p-4 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-text">Export DAC Playlist ({playlistModal.tracks.length} tracks)</h2>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">Playlist Name</span>
              <input value={playlistModal.name} onChange={e => setPlaylistModal(p => ({ ...p, name: e.target.value }))}
                className="w-full rounded-[3px] border border-border bg-base px-2.5 py-1.5 text-text outline-none" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">Playlist Folder on DAC</span>
              <input value={playlistModal.playlistDir} onChange={e => setPlaylistModal(p => ({ ...p, playlistDir: e.target.value }))}
                className="w-full rounded-[3px] border border-border bg-base px-2.5 py-1.5 font-mono text-text outline-none" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1 block text-[11px] text-muted">Format</span>
                <select value={playlistModal.format} onChange={e => setPlaylistModal(p => ({ ...p, format: e.target.value }))}
                  className="w-full rounded-[3px] border border-border bg-base px-2 py-1.5 text-text">
                  <option value="m3u8">M3U8 (UTF-8)</option>
                  <option value="m3u">M3U</option>
                </select>
              </label>
              <label>
                <span className="mb-1 block text-[11px] text-muted">Path Separator</span>
                <select value={playlistModal.separator} onChange={e => setPlaylistModal(p => ({ ...p, separator: e.target.value }))}
                  className="w-full rounded-[3px] border border-border bg-base px-2 py-1.5 text-text">
                  <option value="/">Forward slash (/)</option>
                  <option value="\\">Backslash (\)</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setPlaylistModal(null)} className="rounded-[3px] border border-border px-3 py-1.5 text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={submitExportPlaylist} className="rounded-[3px] bg-accent px-3 py-1.5 font-semibold text-slate-950">Save Playlist</button>
            </div>
          </div>
        </div>
      )}

      {/* SYNC LOCAL TO DAC DRY-RUN MODAL */}
      {syncPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-xl rounded-[4px] border border-border bg-surface p-4 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-text">Dry-Run: Sync Local Library Files to DAC</h2>
            <p className="text-muted">
              Ready to copy <strong className="text-text">{syncPlan.operations.length}</strong> local file(s) ({formatBytes(syncPlan.bytesNeeded)})
              {syncPlan.freeBytes > 0 && ` · DAC free space: ${formatBytes(syncPlan.freeBytes)}`}
              {syncPlan.skipped?.length ? ` · Skipped: ${syncPlan.skipped.length}` : ''}
            </p>
            {!syncPlan.fitsOnDevice && (
              <p className="rounded-[3px] border border-red-500/40 bg-red-500/10 p-2 text-red-300">Warning: Estimated copy size exceeds available DAC free space.</p>
            )}
            <div className="max-h-60 overflow-y-auto rounded-[3px] border border-border bg-base p-2 font-mono text-[11px] space-y-1">
              {syncPlan.operations.slice(0, 150).map(op => (
                <div key={op.relativeTo} className="flex justify-between gap-2">
                  <span className="truncate text-emerald-300">{op.relativeTo}</span>
                  <span className="shrink-0 text-muted">{formatBytes(op.size)}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-muted">{syncProgress ? `Copying ${syncProgress.done}/${syncProgress.total}…` : ''}</span>
              <div className="flex gap-2">
                <button type="button" disabled={syncBusy} onClick={() => setSyncPlan(null)} className="rounded-[3px] border border-border px-3 py-1.5 text-muted hover:text-text">Cancel</button>
                <button type="button" disabled={syncBusy || !syncPlan.operations.length} onClick={executeSyncToDac}
                  className="rounded-[3px] bg-accent px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">
                  {syncBusy ? 'Copying…' : `Copy ${syncPlan.operations.length} File(s) to DAC`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SMART PLACEMENT MODAL (Author / Genre / Playlist + Fuzzy Folder Disambiguation) */}
      {smartPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-2xl rounded-[4px] border border-border bg-surface p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-text">Smart Add to DAC ({smartPlan.items.filter(i => !i.skip).length} tracks)</h2>
                <p className="text-[11px] text-muted">
                  Choose Author folders (with fuzzy match + auto-genre), Playlist, or Both · {formatBytes(smartPlan.bytesNeeded)}
                  {smartPlan.freeBytes > 0 ? ` (${formatBytes(smartPlan.freeBytes)} free)` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setSmartPlan(null)} className="text-muted hover:text-text"><X size={15} /></button>
            </div>

            {/* Placement mode controls */}
            <div className="flex flex-wrap items-center gap-2 border-y border-border py-2">
              {[
                ['author', 'Author Folders'],
                ['playlist', 'Playlist Only'],
                ['both', 'Author Folders + Playlist'],
              ].map(([m, lbl]) => (
                <button key={m} type="button"
                  onClick={() => { setSmartMode(m); void recomputeSmartPlan(smartSourceTracks, { placementMode: m }) }}
                  className={`rounded-[3px] border px-2.5 py-1 text-[11px] ${smartMode === m ? 'border-accent bg-accent/15 text-accent' : 'border-border bg-elevated text-muted hover:text-text'}`}>
                  {lbl}
                </button>
              ))}
              {smartMode !== 'playlist' && (
                <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-text cursor-pointer">
                  <input type="checkbox" className="selection-checkbox h-3.5 w-3.5" checked={smartUseGenre}
                    onChange={e => { const v = e.target.checked; setSmartUseGenre(v); void recomputeSmartPlan(smartSourceTracks, { useGenreFolders: v }) }} />
                  Auto-nest inside Genre folder
                </label>
              )}
            </div>

            {(smartMode === 'playlist' || smartMode === 'both') && (
              <div className="flex items-center gap-2">
                <span className="text-muted shrink-0">Playlist Name:</span>
                <input value={smartPlaylistName}
                  onChange={e => { setSmartPlaylistName(e.target.value); void recomputeSmartPlan(smartSourceTracks, { playlistName: e.target.value }) }}
                  className="flex-1 rounded-[3px] border border-border bg-base px-2.5 py-1 text-text outline-none focus:border-accent" />
              </div>
            )}

            {smartPlan.needsUserChoiceCount > 0 && (
              <p className="rounded-[3px] border border-amber-400/40 bg-amber-400/10 px-2.5 py-1.5 text-amber-200">
                {smartPlan.needsUserChoiceCount} track(s) have similar existing author folders, multiple authors, or missing genres — review choices below before copying.
              </p>
            )}

            <div className="max-h-72 overflow-y-auto divide-y divide-border/60 rounded-[3px] border border-border bg-base">
              {smartPlan.items.map(item => (
                <div key={item.itemKey} className="p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-medium text-text">{item.title}</span>
                      <span className="text-muted"> — {item.artist}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-emerald-300">
                      {item.willCreateFolder ? '+new folder · ' : ''}{item.targetRel}
                    </span>
                  </div>
                  {item.reasons.length > 0 && (
                    <div className="text-[11px] text-amber-300">{item.reasons.join(' · ')}</div>
                  )}
                  {smartMode !== 'playlist' && (item.authorCandidates.length > 0 || item.authors.length > 1 || smartUseGenre) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="text-[10px] text-muted">Folder:</span>
                      {item.authorCandidates.map(c => (
                        <button key={c.relativePath} type="button"
                          onClick={() => {
                            const next = { ...smartOverrides, [item.itemKey]: { ...(smartOverrides[item.itemKey] || {}), authorFolder: c.relativePath } }
                            setSmartOverrides(next)
                            void recomputeSmartPlan(smartSourceTracks, { overrides: next })
                          }}
                          className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${item.chosenAuthorPath === c.relativePath ? 'border-accent bg-accent/15 text-accent' : 'border-border bg-elevated text-muted hover:text-text'}`}>
                          {c.relativePath}
                        </button>
                      ))}
                      {item.authors.map(author => (
                        <button key={author} type="button"
                          onClick={() => {
                            const folder = smartUseGenre && item.chosenGenre ? `${item.chosenGenre}/${author}` : author
                            const next = { ...smartOverrides, [item.itemKey]: { ...(smartOverrides[item.itemKey] || {}), authorFolder: folder } }
                            setSmartOverrides(next)
                            void recomputeSmartPlan(smartSourceTracks, { overrides: next })
                          }}
                          className="rounded-[2px] border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:text-text">
                          + {author}
                        </button>
                      ))}
                      <input
                        value={item.chosenAuthorPath}
                        onChange={e => {
                          const next = { ...smartOverrides, [item.itemKey]: { ...(smartOverrides[item.itemKey] || {}), authorFolder: e.target.value } }
                          setSmartOverrides(next)
                          void recomputeSmartPlan(smartSourceTracks, { overrides: next })
                        }}
                        className="min-w-[140px] flex-1 rounded-[2px] border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text outline-none focus:border-accent"
                        placeholder="Custom folder path…"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-muted">{syncProgress ? `Copying ${syncProgress.done}/${syncProgress.total}…` : ''}</span>
              <div className="flex gap-2">
                <button type="button" disabled={smartBusy} onClick={() => setSmartPlan(null)}
                  className="rounded-[3px] border border-border px-3 py-1.5 text-muted hover:text-text">Cancel</button>
                <button type="button" disabled={smartBusy || !smartPlan.items.some(i => !i.skip && i.isLocalFile)} onClick={executeSmartPlacement}
                  className="rounded-[3px] bg-accent px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">
                  {smartBusy ? 'Adding to DAC…' : `Add ${smartPlan.items.filter(i => !i.skip && i.isLocalFile).length} Track(s) to DAC`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* LOSSLESS STORE LINKS MODAL */}
      {buyLinksTrack && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-[4px] border border-border bg-surface p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-text">Find in Lossless Stores</h2>
              <button type="button" onClick={() => setBuyLinksTrack(null)} className="text-muted hover:text-text"><X size={15} /></button>
            </div>
            <p className="text-muted">{buyLinksTrack.title} — {buyLinksTrack.artist}</p>
            <div className="space-y-1.5">
              {buyLinks.map(link => (
                <button key={link.store} type="button"
                  onClick={() => window.electron?.openExternal?.(link.url) || window.open(link.url, '_blank', 'noopener')}
                  className="flex w-full items-center justify-between rounded-[3px] border border-border bg-elevated px-3 py-2 text-left hover:bg-card">
                  <div>
                    <div className="font-medium text-text">{link.store}</div>
                    <div className="text-[11px] text-muted">{link.format}</div>
                  </div>
                  <ExternalLink size={13} className="text-accent" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
