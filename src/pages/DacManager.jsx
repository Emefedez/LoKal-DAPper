import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  Check, ChevronDown, ChevronRight, Copy, Disc, Download, ExternalLink, FileDown, Folder, FolderPlus,
  HardDrive, Heart, LayoutGrid, List, ListMusic, Loader2, PanelLeft, Pencil, Play,
  RefreshCw, Search, ShieldCheck, Sparkles, Trash2, Upload, Wand2, X,
} from 'lucide-react'
import { api } from '../api'
import EchoPodPanel from '../components/EchoPodPanel'
import { usePlayerStore } from '../store/player'
import { useDownloads } from '../store/downloads'
import { showLoadingToast, showToast } from '../components/Toaster'
import { usePageReady } from '../pageCache'
import { buildFindOnRequest } from '../findOnSources'
import { collectQualityUpgradeTracks } from '../qualityBulk'
import { openLosslessMany } from '../quality'
import { downloadMissingProviderTracks, ghostDownloadMessage } from '../ghostDownloads'
import { playOnline } from '../onlineActions'

const PAGE_SIZE = 100
const T3_MODEL_STORAGE_KEY = 'lokal-dac-t3-model'
const NOT_FOUND_STORAGE_KEY = 'lokal-dac-not-found'

function readNotFound() {
  try { return new Set(JSON.parse(localStorage.getItem(NOT_FOUND_STORAGE_KEY) || '[]')) } catch { return new Set() }
}

function readSavedT3Model() {
  try { return localStorage.getItem(T3_MODEL_STORAGE_KEY) || '' } catch { return '' }
}

function isPlaylistPath(relPath) {
  return /(?:^|\/)playlists?\//i.test(String(relPath || ''))
}

function preferredOnlineProvider() {
  try { return localStorage.getItem('lokal-online-provider') || 'yt' } catch { return 'yt' }
}

function toProviderCandidate(track) {
  return {
    title: track.title,
    artist: track.artist,
    artists: track.artists,
    album: track.album || '',
    duration: Number(track.duration) || 0,
    artwork_url: track.artwork || '',
    spotifyUri: track.uri || undefined,
    source: 'spotify',
  }
}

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
  if (tier === 'hires') return 'border-amber-400/30 bg-amber-400/10 text-amber-300'
  if (tier === 'lossless') return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
  if (tier === 'high') return 'border-sky-400/30 bg-sky-400/10 text-sky-300'
  return 'border-border/60 bg-elevated/70 text-muted'
}

function matchBadge(status) {
  if (status === 'on_dac') return { label: 'On DAC', cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-300' }
  if (status === 'in_local') return { label: 'In Local', cls: 'border-accent/35 bg-accent/10 text-accent' }
  return { label: 'Missing', cls: 'border-border/60 bg-elevated/70 text-muted' }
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
        className={`shrink-0 rounded-md object-cover bg-elevated ${className}`}
      />
    )
  }
  return (
    <div
      style={{ width: size, height: size, backgroundColor: bg, color: fg }}
      className={`shrink-0 flex items-center justify-center rounded-md font-display font-semibold select-none ${size >= 64 ? 'text-lg' : 'text-[11px]'} ${className}`}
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
        className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs cursor-pointer transition-colors ${
          selected ? 'bg-accent/15 text-accent font-medium' : 'text-muted hover:bg-elevated/70 hover:text-text'
        }`}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
      >
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); if (hasChildren) setOpen(v => !v); else onSelect(node.relativePath) }}
          className="w-3.5 shrink-0 text-center text-[10px] opacity-65 hover:opacity-100"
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
            ? <img src={thumb} alt="" className="h-4 w-4 shrink-0 rounded object-cover" />
            : <Folder size={13} className="shrink-0 opacity-75" />}
          <span className="truncate">{node.relativePath ? node.name : 'All Folders'}</span>
        </button>
        <span className="shrink-0 tabular-nums text-[10px] opacity-60">{node.trackCount}</span>
        {node.relativePath && (
          <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button type="button" title="Rename folder" onClick={() => onRename(node.relativePath)} className="rounded p-0.5 hover:text-text">
              <Pencil size={11} />
            </button>
            <button type="button" title="Delete folder" onClick={() => onDelete(node.relativePath)} className="rounded p-0.5 hover:text-red-400">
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

function T3ModelPicker({ providers, value, onChange, loading, compact = false }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const rootRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = e => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const [drv, inst, ...rest] = String(value || '').split('::')
  const slug = rest.join('::')
  const current = providers.flatMap(p => p.models.map(m => ({ p, m }))).find(({ p, m }) => p.driver === drv && p.instanceId === inst && m.slug === slug)
  const needle = q.trim().toLowerCase()
  const groups = providers.map(p => ({
    p,
    models: p.models.filter(m => !needle || `${m.name} ${m.slug} ${p.label} ${p.driver}`.toLowerCase().includes(needle)),
  })).filter(g => g.models.length)
  const total = groups.reduce((n, g) => n + g.models.length, 0)
  return (
    <div ref={rootRef} className={`relative ${compact ? 'max-w-[260px]' : 'max-w-[320px]'} flex-1`}>
      <button type="button" onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-2 rounded-lg border border-border/70 bg-base px-2.5 py-1.5 text-left text-xs text-text hover:border-accent/50">
        <Search size={12} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">
          {current ? current.m.name : (loading ? 'Loading models…' : 'Choose model…')}
        </span>
        {current && <span className="shrink-0 rounded bg-white/10 px-1 py-px text-[9px] text-muted">{current.p.label}</span>}
        <ChevronDown size={12} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute left-0 z-50 mt-1 w-[360px] max-w-[90vw] rounded-xl border border-border bg-surface shadow-2xl">
          <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
            <Search size={14} className="shrink-0 text-accent" />
            <input autoFocus value={q} onChange={e => setQ(e.target.value)}
              onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setOpen(false) }}
              placeholder={`Search ${providers.reduce((n, p) => n + p.models.length, 0)} models…`}
              className="min-w-0 flex-1 bg-transparent text-xs text-text outline-none placeholder:text-muted" />
            {q && <button type="button" onClick={() => setQ('')} className="text-muted hover:text-text"><X size={12} /></button>}
          </div>
          <div className="max-h-72 overflow-y-auto p-1.5">
            {!total && <p className="px-3 py-4 text-center text-[11px] text-muted">No models match “{q}”.</p>}
            {groups.map(({ p, models }) => (
              <div key={`${p.driver}:${p.instanceId}`} className="mb-1">
                <div className="px-2 pb-0.5 pt-1.5 text-[10px] font-display uppercase tracking-wider text-muted">{p.label} · {models.length}</div>
                {models.map(m => {
                  const key = `${p.driver}::${p.instanceId}::${m.slug}`
                  return (
                    <button key={key} type="button" onClick={() => { onChange(key); setOpen(false); setQ('') }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs ${key === value ? 'bg-accent/15 text-accent' : 'text-text hover:bg-white/[0.06]'}`}>
                      <span className="truncate">{m.name}</span>
                      {key === value && <Check size={12} className="shrink-0" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}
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
  const nav = useNavigate()
  const location = useLocation()
  const playQueue = usePlayerStore(s => s.playQueue)

  // Primary navigation inside DAC / DAP hub
  const [section, setSection] = useState('library') // library | reorganize | duplicates | spotify
  const [showFolderPane, setShowFolderPane] = useState(false)
  const [showEmptyFolders, setShowEmptyFolders] = useState(false)
  const [layoutMode, setLayoutMode] = useState('tree') // tree (grouped) | list

  const [devices, setDevices] = useState([])
  const [config, setConfig] = useState({ rootPath: '', template: '{artist}/{album}/{track} - {title}', recentPaths: [], presets: [] })
  const [scan, setScan] = useState(null)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(null)
  const [error, setError] = useState('')

  // Folder-aware browser state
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
  const [smartDraftPaths, setSmartDraftPaths] = useState({})
  const smartRecomputeTimerRef = useRef(null)
  const smartPlanSeqRef = useRef(0)
  const [smartPlan, setSmartPlan] = useState(null)
  const [smartRemoveReplaced, setSmartRemoveReplaced] = useState(false)
  const [smartTrashLocal, setSmartTrashLocal] = useState(false)
  const [smartIncludeUpgrades, setSmartIncludeUpgrades] = useState(false)
  const [smartHideSkipped, setSmartHideSkipped] = useState(true)
  const [smartPlanning, setSmartPlanning] = useState(false)
  const [smartBusy, setSmartBusy] = useState(false)

  // T3Code LLM Autofill state
  const [t3Providers, setT3Providers] = useState([])
  const [t3ModelKey, setT3ModelKey] = useState(readSavedT3Model) // `${driver}::${instanceId}::${slug}`
  const [t3LoadingModels, setT3LoadingModels] = useState(false)
  const [t3Busy, setT3Busy] = useState(false)
  const [t3Error, setT3Error] = useState('')

  // Reorganize & Smart Artist Sort state
  const [reorgMode, setReorgMode] = useState('smart') // smart (gather loose/misplaced by artist) | template (all tracks)
  const [template, setTemplate] = useState('{artist}/{album}/{track} - {title}')
  const [reorgPlan, setReorgPlan] = useState(null)
  const [smartSortOnlyExisting, setSmartSortOnlyExisting] = useState(false)
  const [smartSortPlan, setSmartSortPlan] = useState(null)
  const [smartSortDisabled, setSmartSortDisabled] = useState(() => new Set())
  const [smartSortTargets, setSmartSortTargets] = useState({})
  const [smartSortCollapsed, setSmartSortCollapsed] = useState(() => new Set())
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
  const [spDownloading, setSpDownloading] = useState(false)
  // Spotify track ids Lokal could not find on any playback source: tinted red so they can be added by hand.
  const [spNotFound, setSpNotFound] = useState(readNotFound)
  const [downloadingIds, setDownloadingIds] = useState(() => new Set())
  const spDownloadingRef = useRef(false)
  const spTracksRef = useRef(spTracks)
  spTracksRef.current = spTracks

  const [syncPlan, setSyncPlan] = useState(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncProgress, setSyncProgress] = useState(null)
  const [buyLinksTrack, setBuyLinksTrack] = useState(null)
  const [buyLinks, setBuyLinks] = useState([])

  /** Send a track or query directly to Lokal's built-in online Search page (same findOn petition). */
  const openInLokalSearch = useCallback((trackOrQuery, providerOverride = null) => {
    const provider = providerOverride || preferredOnlineProvider()
    const request = typeof trackOrQuery === 'string'
      ? { provider, query: trackOrQuery.trim() }
      : buildFindOnRequest(provider, null, {
          title: trackOrQuery?.title,
          artist: trackOrQuery?.artist,
          artists: trackOrQuery?.artists,
        })
    if (!request.query) return
    nav('/search', { state: { findOn: request } })
  }, [nav])

  /** Queue missing tracks through Lokal's native online search & download pipeline (same as SpotifyPlaylist). */
  const downloadMissingTracks = useCallback(async (tracks) => {
    const list = (Array.isArray(tracks) ? tracks : []).filter(t => t?.title)
    if (!list.length || spDownloadingRef.current) return
    spDownloadingRef.current = true
    setSpDownloading(true)
    const ids = list.map(t => t.id).filter(Boolean)
    setDownloadingIds(prev => {
      const next = new Set(prev)
      ids.forEach(id => next.add(id))
      return next
    })
    const toast = showLoadingToast(
      list.length === 1
        ? `Finding “${list[0].title}” to download…`
        : `Finding ${list.length} songs to download…`
    )
    try {
      const unresolvedKeys = new Set()
      const keyOf = t => t.spotifyUri || `${t.title}::${t.artist}`
      const result = await downloadMissingProviderTracks(list.map(toProviderCandidate), {
        onProgress: (message, progress) => toast.update(message, progress),
        onUnresolved: cand => unresolvedKeys.add(keyOf(cand)),
      })
      const failedIds = list.filter(t => unresolvedKeys.has(keyOf(toProviderCandidate(t)))).map(t => t.id)
      setSpNotFound(prev => {
        const next = new Set(prev)
        ids.forEach(id => next.delete(id))
        failedIds.forEach(id => next.add(id))
        try { localStorage.setItem(NOT_FOUND_STORAGE_KEY, JSON.stringify([...next].slice(-2000))) } catch {}
        return next
      })
      toast.close(ghostDownloadMessage(result) + (failedIds.length ? ` — ${failedIds.length} marked red to add manually` : ''))
      useDownloads.getState().load?.()
    } catch (err) {
      toast.close(err?.message || 'Could not download the missing songs.')
    } finally {
      spDownloadingRef.current = false
      setSpDownloading(false)
      setDownloadingIds(prev => {
        const next = new Set(prev)
        ids.forEach(id => next.delete(id))
        return next
      })
    }
  }, [])

  // Auto-rematch Spotify tracks whenever Lokal indexes newly downloaded files
  useEffect(() => {
    const onLibraryRefresh = async () => {
      if (!spTracksRef.current.length) return
      const rematched = await api.spotifyOauthRematch(spTracksRef.current).catch(() => null)
      if (Array.isArray(rematched?.tracks)) {
        setSpTracks(rematched.tracks)
        setSpStats(rematched.stats)
      }
    }
    window.addEventListener('lokal:refresh', onLibraryRefresh)
    return () => window.removeEventListener('lokal:refresh', onLibraryRefresh)
  }, [])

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
    if (spTracksRef.current.length) {
      const rematched = await api.spotifyOauthRematch(spTracksRef.current)
      if (Array.isArray(rematched?.tracks)) {
        setSpTracks(rematched.tracks)
        setSpStats(rematched.stats)
      }
    }
  }, [config.rootPath])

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

  const ejectDrive = async (rootPath) => {
    const player = usePlayerStore.getState()
    const normalize = value => String(value || '').replaceAll('\\', '/').replace(/^([A-Z]):/, (_, letter) => letter.toLowerCase() + ':')
    const root = normalize(rootPath).replace(/\/$/, '')
    if (normalize(player.currentTrack?.file_path).startsWith(`${root}/`)) {
      usePlayerStore.setState({ currentTrack: null, queue: [], queueIndex: -1, isPlaying: false, playbackGeneration: player.playbackGeneration + 1 })
      for (const element of [player.audioRef?.current, player.cfAudioRef?.current]) {
        if (!element) continue
        element.pause()
        element.removeAttribute('src')
        element.load()
      }
    }
    const result = await api.dacEject({ rootPath })
    if (!result?.error) {
      if (rootPath === config.rootPath) {
        setConfig(await api.dacGetConfig())
        setScan(null)
        setActiveFolder('')
        setInspectedTrack(null)
      }
      await refreshDevices()
    }
    return result
  }

  const artworks = scan?.artworks || {}
  const activeNode = useMemo(() => findTreeNode(scan?.tree, activeFolder), [scan?.tree, activeFolder])
  const childFolders = activeNode?.children || []
  const populatedChildFolders = useMemo(() => childFolders.filter(f => (f.trackCount || 0) > 0), [childFolders])
  const emptyChildFolders = useMemo(() => childFolders.filter(f => (f.trackCount || 0) === 0), [childFolders])
  const displayedChildFolders = useMemo(
    () => (showEmptyFolders ? childFolders : populatedChildFolders),
    [showEmptyFolders, childFolders, populatedChildFolders]
  )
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

  // Group visible tracks by folder path for grouped view
  const groupedTracks = useMemo(() => {
    const groups = new Map()
    for (const tr of visibleTracks) {
      const key = tr.folder || ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(tr)
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [visibleTracks])

  // Avoid showing a redundant folder card grid when grouped view already displays the single folder
  const showChildFolderCards = !query && (
    displayedChildFolders.length > 1 ||
    (layoutMode === 'list' && displayedChildFolders.length > 0) ||
    (showEmptyFolders && emptyChildFolders.length > 0)
  )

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

  // Recompute Smart Placement dry-run whenever options/overrides change (guarded against stale responses)
  const recomputeSmartPlan = useCallback(async (tracks, opts = {}) => {
    if (!config.rootPath || !tracks?.length) return
    const seq = ++smartPlanSeqRef.current
    setSmartPlanning(true)
    const plan = await api.dacPlanSmartPlacement({
      rootPath: config.rootPath,
      tracks,
      placementMode: opts.placementMode ?? smartMode,
      useGenreFolders: opts.useGenreFolders ?? smartUseGenre,
      playlistName: opts.playlistName ?? smartPlaylistName,
      overrides: opts.overrides ?? smartOverrides,
      includeQualityUpgrades: opts.includeQualityUpgrades ?? smartIncludeUpgrades,
    })
    if (seq !== smartPlanSeqRef.current) return
    setSmartPlanning(false)
    if (plan?.error) { showToast(plan.error); return }
    setSmartPlan(plan)
  }, [config.rootPath, smartMode, smartUseGenre, smartPlaylistName, smartOverrides, smartIncludeUpgrades])

  const clearSmartQueue = () => {
    clearTimeout(smartRecomputeTimerRef.current)
    if (smartStageDir) void api.dacDiscardStage({ stageDir: smartStageDir })
    smartPlanSeqRef.current += 1
    setSmartPlanning(false)
    setSmartPlan(null)
    setSmartSourceTracks([])
    setSmartStageDir('')
  }

  const removeSkippedFromQueue = () => {
    const keep = new Set(smartPlan.items.filter(item => !item.skip).map(item => item.sourcePath))
    const remaining = smartSourceTracks.filter(track => keep.has(String(track.file_path || track.filePath || '').trim()))
    if (!remaining.length) { clearSmartQueue(); return }
    setSmartSourceTracks(remaining)
    void recomputeSmartPlan(remaining)
  }

  const toggleSyncUpgrades = (enabled) => {
    const overrides = { ...smartOverrides }
    for (const item of smartPlan.items.filter(row => row.betterQualityLocal)) {
      if (overrides[item.itemKey]) {
        const { skip, ...other } = overrides[item.itemKey]
        overrides[item.itemKey] = other
      }
    }
    setSmartOverrides(overrides)
    setSmartIncludeUpgrades(enabled)
    void recomputeSmartPlan(smartSourceTracks, { overrides, includeQualityUpgrades: enabled })
  }

  const openSmartPlacement = async (tracks, { playlistName = 'DAC Sync', stageDir = '' } = {}) => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    if (!tracks?.length) { showToast('No owned local files selected to add to the DAC.'); return }
    clearTimeout(smartRecomputeTimerRef.current)
    if (smartStageDir && smartStageDir !== stageDir) void api.dacDiscardStage({ stageDir: smartStageDir })
    setSmartSourceTracks(tracks)
    setSmartStageDir(stageDir)
    setSmartPlaylistName(playlistName)
    setSmartOverrides({})
    setSmartDraftPaths({})
    await recomputeSmartPlan(tracks, { playlistName, overrides: {} })
  }

  const setSmartFolderImmediate = (itemKey, folderPath) => {
    clearTimeout(smartRecomputeTimerRef.current)
    setSmartDraftPaths(prev => ({ ...prev, [itemKey]: folderPath }))
    const next = { ...smartOverrides, [itemKey]: { ...(smartOverrides[itemKey] || {}), authorFolder: folderPath } }
    setSmartOverrides(next)
    void recomputeSmartPlan(smartSourceTracks, { overrides: next })
  }

  const setSmartFolderTyping = (itemKey, rawValue) => {
    // Keep raw typed string (spaces, cursor position, arrow keys) untouched locally
    setSmartDraftPaths(prev => ({ ...prev, [itemKey]: rawValue }))
    const next = { ...smartOverrides, [itemKey]: { ...(smartOverrides[itemKey] || {}), authorFolder: rawValue } }
    setSmartOverrides(next)
    clearTimeout(smartRecomputeTimerRef.current)
    smartRecomputeTimerRef.current = setTimeout(() => {
      void recomputeSmartPlan(smartSourceTracks, { overrides: next })
    }, 250)
  }

  const toggleSmartSkip = (itemKey, skip) => {
    const next = { ...smartOverrides, [itemKey]: { ...(smartOverrides[itemKey] || {}), skip } }
    setSmartOverrides(next)
    // Optimistically update checkbox state immediately so rapid toggling never lags or reverts
    setSmartPlan(prev => prev ? {
      ...prev,
      items: prev.items.map(it => it.itemKey === itemKey ? { ...it, skip } : it),
    } : prev)
    void recomputeSmartPlan(smartSourceTracks, { overrides: next })
  }

  const handleImportZip = async () => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    const res = await api.dacStageZip()
    if (res?.canceled) return
    if (res?.error) { showToast(res.error); return }
    await openSmartPlacement(res.tracks || [], { playlistName: 'Imported Archive', stageDir: res.stageDir || '' })
  }

  const refreshT3Models = useCallback(async () => {
    setT3LoadingModels(true)
    setT3Error('')
    const res = await api.dacT3ListModels().catch(err => ({ ok: false, error: err?.message }))
    setT3LoadingModels(false)
    if (!res?.ok || !Array.isArray(res.providers)) {
      setT3Error(res?.error || 'T3Code backend unavailable.')
      return
    }
    setT3Providers(res.providers)
    if (!t3ModelKey) {
      const firstProvider = res.providers[0]
      const firstModel = firstProvider?.models?.[0]
      if (firstProvider && firstModel) {
        const key = `${firstProvider.driver}::${firstProvider.instanceId}::${firstModel.slug}`
        setT3ModelKey(key)
        try { localStorage.setItem(T3_MODEL_STORAGE_KEY, key) } catch {}
      }
    }
  }, [t3ModelKey])

  const parseSelectedT3Model = () => {
    const [driver, instanceId, ...rest] = String(t3ModelKey || '').split('::')
    const model = rest.join('::')
    if (!driver || !model) return null
    return { driver, instanceId: instanceId || driver, model }
  }

  // Load T3Code models on demand when opening Smart Add modal or Reorganize tab
  useEffect(() => {
    if ((smartPlan || section === 'reorganize') && !t3Providers.length && !t3LoadingModels && !t3Error) {
      void refreshT3Models()
    }
  }, [smartPlan, section, t3Providers.length, t3LoadingModels, t3Error, refreshT3Models])

  // Replace lossy / fake-lossless files with the least lossy copy found
  // (Monochrome, addons) before they go to the DAP; the dialog asks first.
  const handleUpgradeBeforeSync = async () => {
    showToast('Looking for lossy songs in your library…')
    try {
      const eligible = await collectQualityUpgradeTracks(api.qualityList, 'upgradable')
      if (!eligible?.length) { showToast('No songs in your library need a lossless upgrade.'); return }
      openLosslessMany(eligible)
    } catch (error) { showToast(error?.message || 'Could not load songs for lossless upgrades.') }
  }

  const handleSyncFullLocalLibrary = async () => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    const res = await api.dacPrepareFullLibrarySync({ rootPath: config.rootPath })
    if (res?.error) { showToast(res.error); return }
    const s = res?.stats || {}
    if (!res?.tracks?.length) {
      showToast(`Nothing new to sync (${s.skippedAlreadyOnDac || 0} already on DAC, ${s.skippedWorseQuality || 0} skipped as lower quality).`)
      return
    }
    const skippedParts = [
      s.skippedAlreadyOnDac && `${s.skippedAlreadyOnDac} already on DAC`,
      s.skippedWorseQuality && `${s.skippedWorseQuality} lower-quality skipped`,
      s.upgrades && `${s.upgrades} quality upgrade(s)`,
    ].filter(Boolean).join(' · ')
    if (skippedParts) showToast(`Ready: ${res.tracks.length} track(s) (${skippedParts})`)
    await openSmartPlacement(res.tracks, { playlistName: 'Local Library Sync' })
  }

  const autofillSmartPlacementWithT3 = async () => {
    const sel = parseSelectedT3Model()
    if (!sel) { showToast('Choose a T3Code model first.'); return }
    if (!smartPlan?.items?.length) return
    const activeItems = smartPlan.items.filter(it => !it.skip)
    if (!activeItems.length) { showToast('No active tracks to place.'); return }
    setT3Busy(true); setT3Error('')
    const toast = showLoadingToast(`Asking ${sel.model} for folder placements…`)
    try {
      const res = await api.dacT3SuggestPlacement({
        ...sel,
        existingFolders: smartPlan.existingFolders || [],
        existingTracks: (scan?.tracks || []).slice(0, 500).map(t => `${t.artist} - ${t.title} [${t.folder}]`),
        tracks: smartPlan.items.map(it => ({
          onDac: Boolean(it.alreadyOnDac),
          itemKey: it.itemKey,
          title: it.title,
          artist: it.artist,
          genre: it.genre,
          currentFolder: it.chosenAuthorPath,
        })),
      })
      if (!res?.ok || !res.placements) {
        const msg = res?.error || 'T3Code LLM placement failed.'
        setT3Error(msg)
        toast.close(msg)
        return
      }
      const nextOverrides = { ...smartOverrides }
      const nextDrafts = { ...smartDraftPaths }
      let appliedCount = 0
      for (const [k, folder] of Object.entries(res.placements)) {
        if (folder === '__SKIP__') {
          nextOverrides[k] = { ...(nextOverrides[k] || {}), skip: true }
          appliedCount += 1
          continue
        }
        nextOverrides[k] = { ...(nextOverrides[k] || {}), authorFolder: folder }
        nextDrafts[k] = folder
        appliedCount += 1
      }
      setSmartOverrides(nextOverrides)
      setSmartDraftPaths(nextDrafts)
      await recomputeSmartPlan(smartSourceTracks, { overrides: nextOverrides })
      toast.close(`AI autofilled ${appliedCount} track placement(s) — review before adding.`)
    } catch (err) {
      const msg = err?.message || 'T3Code LLM request failed.'
      setT3Error(msg)
      toast.close(msg)
    } finally {
      setT3Busy(false)
    }
  }

  const reviewDacPlacementWithT3 = async () => {
    const sel = parseSelectedT3Model()
    if (!sel) { showToast('Choose a T3Code model first.'); return }
    if (!scan?.tracks?.length) return
    setT3Busy(true); setT3Error('')
    const toast = showLoadingToast(`Reviewing DAC placement with ${sel.model}…`)
    try {
      // Collect existing folders from the DAC scan tree
      const existingFolders = []
      const walkTree = (n) => {
        if (!n) return
        if (n.relativePath) existingFolders.push(n.relativePath)
        for (const c of n.children || []) walkTree(c)
      }
      walkTree(scan.tree)

      const res = await api.dacT3SuggestPlacement({
        ...sel,
        existingFolders: existingFolders.sort((a, b) => a.localeCompare(b)),
        existingTracks: scan.tracks.slice(0, 500).map(t => `${t.artist} - ${t.title} [${t.folder}]`),
        tracks: scan.tracks.slice(0, 80).map(tr => ({
          itemKey: tr.relativePath,
          title: tr.title,
          artist: tr.artist,
          album: tr.album,
          genre: tr.genre,
          currentFolder: tr.folder,
        })),
      })
      if (!res?.ok || !res.placements) {
        const msg = res?.error || 'T3Code placement review failed.'
        setT3Error(msg)
        toast.close(msg)
        return
      }
      const existingLower = new Set(existingFolders.map(f => f.toLowerCase()))
      const operations = []
      let unchanged = 0
      for (const tr of scan.tracks) {
        const suggested = res.placements[tr.relativePath]
        if (suggested === undefined || suggested === '__SKIP__' || suggested === tr.folder) {
          unchanged += 1
          continue
        }
        const relativeTo = suggested ? `${suggested}/${tr.fileName}` : tr.fileName
        if (relativeTo === tr.relativePath) {
          unchanged += 1
          continue
        }
        operations.push({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          fileName: tr.fileName,
          relativeFrom: tr.relativePath,
          relativeTo,
          targetFolder: suggested,
          size: tr.size || 0,
          reason: `AI (${sel.model})`,
          willCreateFolder: Boolean(suggested) && !existingLower.has(suggested.toLowerCase()),
          candidates: [],
        })
      }
      setSmartSortPlan({
        rootPath: config.rootPath,
        existingFolders: existingFolders.sort((a, b) => a.localeCompare(b)),
        operations,
        unchanged,
        totalScanned: scan.tracks.length,
      })
      setSmartSortDisabled(new Set())
      setSmartSortTargets({})
      toast.close(operations.length ? `AI proposed ${operations.length} move(s) — review below.` : 'AI confirmed your DAC folders look good.')
    } catch (err) {
      const msg = err?.message || 'T3Code placement review failed.'
      setT3Error(msg)
      toast.close(msg)
    } finally {
      setT3Busy(false)
    }
  }

  const executeSmartPlacement = async () => {
    if (!smartPlan) return
    setSmartBusy(true); setSyncProgress(null)
    const res = await api.dacApplySmartPlacement({
      rootPath: config.rootPath,
      plan: { ...smartPlan, removeReplacedCopies: smartRemoveReplaced, trashLowerQualityLocal: smartTrashLocal },
    })
    setSmartBusy(false); setSyncProgress(null)
    if (res?.error) { showToast(res.error); return }
    const plMsg = res.playlistResult?.relativePath ? ` + saved ${res.playlistResult.relativePath}` : ''
    const removedLocal = res.replacements?.reduce((count, item) => count + item.removedIds.length, 0) || 0
    const details = [
      res.removedDuplicates?.length && `${res.removedDuplicates.length} lower-quality DAP copies removed`,
      removedLocal && `${removedLocal} local library copies merged`,
      res.failed?.length && `${res.failed.length} copy failures`,
      res.cleanupFailed?.length && `${res.cleanupFailed.length} cleanup failures`,
    ].filter(Boolean)
    showToast(`Added ${res.copied?.length || 0} track(s) to DAC${plMsg}${details.length ? ` · ${details.join(' · ')}` : ''}`)
    if (res.warnings?.length) showToast(res.warnings[0])
    if (res.failed?.length) {
      showToast(res.failed[0].error)
      const failedSources = new Set(res.failed.map(item => item.sourcePath))
      const retryTracks = smartSourceTracks.filter(track => failedSources.has(String(track.file_path || track.filePath || '').trim()))
      setSmartSourceTracks(retryTracks)
      await runScan(config.rootPath)
      await recomputeSmartPlan(retryTracks)
      return
    }
    clearSmartQueue()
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
      const anySelected = visibleTracks.some(t => prev.has(t.relativePath))
      if (anySelected) {
        const next = new Set(prev)
        visibleTracks.forEach(t => next.delete(t.relativePath))
        return next
      }
      const next = new Set(prev)
      visibleTracks.forEach(t => next.add(t.relativePath))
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

  const deletePaths = async (paths, { isFolder = false, label = '' } = {}) => {
    if (!paths.length) return
    const promptText = isFolder
      ? `Permanently delete folder “${label || paths[0]}” and everything inside it from the DAC?`
      : `Permanently delete ${paths.length} item(s) from the DAC?`
    if (!window.confirm(promptText)) return
    const res = await api.dacDelete({ rootPath: config.rootPath, paths, useTrash: false })
    if (res?.error) { showToast(res.error); return }
    showToast(`Removed ${res.removed?.length || 0} item(s)${res.failed?.length ? `, ${res.failed.length} failed` : ''}`)
    const matchesDeleted = (rel) => paths.some(p => rel === p || rel.startsWith(`${p}/`))
    if (inspectedTrack && matchesDeleted(inspectedTrack.relativePath)) setInspectedTrack(null)
    if (activeFolder && matchesDeleted(activeFolder)) {
      const parent = activeFolder.split('/').slice(0, -1).join('/')
      setActiveFolder(matchesDeleted(parent) ? '' : parent)
    }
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

  // Handle "Sync to DAP" handed off from the Downloads manager panel
  const handledSyncKeyRef = useRef(null)
  useEffect(() => {
    const incoming = location.state?.syncTracks
    if (!Array.isArray(incoming) || !incoming.length || !config.rootPath || !scan) return
    if (handledSyncKeyRef.current === location.key) return
    handledSyncKeyRef.current = location.key
    void openSmartPlacement(incoming, { playlistName: location.state?.playlistName || 'Downloaded' })
  }, [location.key, location.state, config.rootPath, scan]) // eslint-disable-line react-hooks/exhaustive-deps

  const previewReorganize = async () => {
    if (!scan?.tracks?.length) return
    await api.dacSetConfig({ template })
    const plan = await api.dacPlanReorganize({ rootPath: config.rootPath, tracks: scan.tracks, template })
    if (plan?.error) { showToast(plan.error); return }
    setReorgPlan(plan)
  }

  const previewSmartSort = async (onlyExistingOverride = null) => {
    if (!scan?.tracks?.length) return
    const onlyExisting = onlyExistingOverride !== null ? onlyExistingOverride : smartSortOnlyExisting
    const plan = await api.dacPlanSmartSort({
      rootPath: config.rootPath,
      tracks: scan.tracks,
      groupLooseMin: 2,
      onlyExisting,
    })
    if (plan?.error) { showToast(plan.error); return }
    setSmartSortPlan(plan)
    setSmartSortDisabled(new Set())
    setSmartSortTargets({})
  }

  const smartSortGroups = useMemo(() => {
    const map = new Map()
    for (const op of smartSortPlan?.operations || []) {
      const folder = smartSortTargets[op.relativeFrom] !== undefined ? smartSortTargets[op.relativeFrom] : (op.targetFolder || '')
      if (!map.has(folder)) map.set(folder, [])
      map.get(folder).push(op)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([folder, ops]) => ({ folder, ops }))
  }, [smartSortPlan, smartSortTargets])

  const executeSmartSort = async () => {
    if (!smartSortPlan?.operations?.length) return
    const activeOps = smartSortPlan.operations
      .filter(op => !smartSortDisabled.has(op.relativeFrom))
      .map(op => {
        const customFolder = smartSortTargets[op.relativeFrom]
        if (customFolder === undefined) return op
        const cleanFolder = String(customFolder || '').replace(/^\/+|\/+$/g, '')
        const relativeTo = cleanFolder ? `${cleanFolder}/${op.fileName}` : op.fileName
        return { ...op, relativeTo }
      })
      .filter(op => op.relativeTo !== op.relativeFrom)
    if (!activeOps.length) { showToast('No moves selected.'); return }
    setReorgBusy(true)
    const res = await api.dacApplyReorganize({ rootPath: config.rootPath, operations: activeOps, pruneEmpty: true })
    setReorgBusy(false)
    if (res?.error) { showToast(res.error); return }
    showToast(`Sorted ${res.moved?.length || 0} track(s)${res.pruned?.length ? `, pruned ${res.pruned.length} empty folder(s)` : ''}`)
    setSmartSortPlan(null)
    await runScan(config.rootPath)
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

  const selectedLocalSpotifyTracks = useMemo(
    () => selectedSpotifyTracks.filter(t => t.localMatch?.file_path),
    [selectedSpotifyTracks]
  )

  const selectedMissingSpotifyTracks = useMemo(
    () => selectedSpotifyTracks.filter(t => t.matchStatus === 'missing'),
    [selectedSpotifyTracks]
  )

  const selectedOnDacSpotifyTracks = useMemo(
    () => selectedSpotifyTracks.filter(t => t.matchStatus === 'on_dac' && t.dacMatch?.relativePath),
    [selectedSpotifyTracks]
  )

  const previewSyncToDac = async () => {
    if (!config.rootPath) { showToast('Select a DAC storage folder first.'); return }
    const localMatches = selectedLocalSpotifyTracks.map(t => ({
      ...t.localMatch,
      genre: t.localMatch.genre || '',
    }))
    if (!localMatches.length) {
      showToast('No downloaded local files in selection. Use Download Missing or open Search to get them first.')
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

  const playSpotifyTrack = useCallback(async (tr) => {
    if (!tr) return
    const ctxName = spActivePlaylist?.name || 'Spotify Sync'
    if (tr.dacMatch?.filePath && playQueue) {
      playQueue([{
        id: `dac:${tr.dacMatch.id || tr.dacMatch.relativePath}`,
        file_path: tr.dacMatch.filePath,
        title: tr.dacMatch.title || tr.title,
        artist: tr.dacMatch.artist || tr.artist,
        album: tr.dacMatch.album || tr.album,
        duration: tr.dacMatch.duration || tr.duration,
        bitrate: tr.dacMatch.bitrate,
        artwork_url: (tr.dacMatch.artworkKey && artworks[tr.dacMatch.artworkKey]) || tr.artwork || null,
      }], 0, { type: 'dac', name: ctxName })
      return
    }
    if (tr.localMatch?.file_path && playQueue) {
      playQueue([{
        ...tr.localMatch,
        artwork_url: tr.localMatch.artwork_url || tr.artwork || null,
      }], 0, { type: 'dac', name: ctxName })
      return
    }
    await playOnline([toProviderCandidate(tr)], { name: ctxName })
  }, [artworks, playQueue, spActivePlaylist?.name])

  const openBuyLinks = async (track) => {
    setBuyLinksTrack(track)
    const res = await api.spotifyOauthBuyLinks({ artist: track.artist, title: track.title })
    setBuyLinks(res?.links || [])
  }

  const summary = scan?.summary
  const capacityTotal = summary?.capacityTotalBytes || ((summary?.usedBytes || 0) + (summary?.freeBytes || 0))
  const usedPct = capacityTotal > 0 ? Math.min(100, Math.round(((summary?.usedBytes || 0) / capacityTotal) * 100)) : 0
  const deviceDisplayName = scan?.tree?.name || (config.rootPath ? config.rootPath.split('/').filter(Boolean).pop() : 'DAC / DAP')
  const losslessCount = (summary?.qualityCounts?.hires || 0) + (summary?.qualityCounts?.lossless || 0)

  return (
    <div className="flex flex-col min-h-full p-6 pb-12 space-y-5">
      {/* Clean Native Header */}
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <HardDrive size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="truncate text-xl font-semibold text-white">{deviceDisplayName}</h1>
                {summary && (
                  <span className="text-xs text-muted tabular-nums">
                    {summary.totalTracks} tracks · {losslessCount} lossless · {formatBytes(summary.totalBytes)}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-muted">
                <span className="truncate font-mono text-[11px] opacity-80">
                  {config.rootPath || 'Select a mounted DAC / DAP drive or folder to begin'}
                </span>
                {capacityTotal > 0 && (
                  <span className="inline-flex items-center gap-2 tabular-nums">
                    <span className="h-1.5 w-20 overflow-hidden rounded-full bg-elevated">
                      <span className="block h-full rounded-full bg-accent" style={{ width: `${usedPct}%` }} />
                    </span>
                    <span className="text-[11px]">{formatBytes(summary.freeBytes)} free</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={refreshDevices} title="Refresh detected drives"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-elevated/50 px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-card hover:text-text">
              <RefreshCw size={13} /> Drives
            </button>
            <button type="button" onClick={handleSyncFullLocalLibrary} disabled={!config.rootPath}
              title="Sync your entire downloaded Lokal library onto the DAP (skips duplicates and worse-quality copies)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/25 disabled:opacity-40">
              <Upload size={13} /> Sync Local Library
            </button>
            <button type="button" onClick={handleUpgradeBeforeSync}
              title="Find lossless copies of your lossy songs (Monochrome, addons) so the DAP gets the least lossy version"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-elevated/50 px-3 py-1.5 text-xs text-text transition-colors hover:bg-card">
              <Download size={13} /> Upgrade lossy songs
            </button>
            <button type="button" onClick={handleImportZip} disabled={!config.rootPath}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-elevated/50 px-3 py-1.5 text-xs text-text transition-colors hover:bg-card disabled:opacity-40">
              <Upload size={13} /> Import ZIP
            </button>
            <button type="button" onClick={browseRoot}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-elevated/50 px-3 py-1.5 text-xs text-text transition-colors hover:bg-card">
              <Folder size={13} /> Open Folder
            </button>
            {devices.some(device => device.path === config.rootPath) && (
              <button type="button" disabled={scanning || smartBusy || syncBusy}
                onClick={async () => { const result = await ejectDrive(config.rootPath); showToast(result.error || 'DAP drive ejected.') }}
                className="rounded-lg border border-border/70 bg-elevated/50 px-3 py-1.5 text-xs text-text hover:bg-card disabled:opacity-40">
                Eject
              </button>
            )}
            <button type="button" disabled={!config.rootPath || scanning} onClick={() => runScan(config.rootPath)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-opacity hover:opacity-90 disabled:opacity-40">
              <RefreshCw size={13} className={scanning ? 'animate-spin' : ''} />
              {scanning ? (scanProgress ? `${scanProgress.done}/${scanProgress.total}` : 'Scanning…') : 'Rescan'}
            </button>
          </div>
        </div>

        {/* Navigation Segmented Control + Quick Drive Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="DAC sections"
            className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-border/70 bg-elevated/50 p-1">
            {[
              ['library', `Library (${scan?.tracks?.length || 0})`],
              ['reorganize', 'Review Placement'],
              ['duplicates', `Duplicates (${scan?.duplicates?.length || 0})`],
              ['spotify', 'Spotify Sync'],
              ['echopod', 'EchoPod'],
            ].map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={section === id} onClick={() => setSection(id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  section === id
                    ? 'bg-accent/20 text-accent'
                    : 'text-muted hover:bg-card hover:text-white'
                }`}>
                {label}
              </button>
            ))}
          </div>

          {(devices.length > 0 || config.recentPaths?.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {devices.map(dev => {
                const roleLabel = dev.storageRole === 'sd' ? 'SD' : dev.storageRole === 'internal' ? 'Internal' : null
                return (
                  <button key={dev.path} type="button" onClick={() => selectRoot(dev.path)}
                    title={`${dev.path}${dev.totalBytes > 0 ? ` · ${formatBytes(dev.freeBytes)} free of ${formatBytes(dev.totalBytes)}` : ''}`}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors ${
                      config.rootPath === dev.path
                        ? 'border-accent/40 bg-accent/15 text-accent'
                        : 'border-border/60 bg-elevated/40 text-muted hover:bg-card hover:text-text'
                    }`}>
                    <HardDrive size={11} />
                    {roleLabel && <span className="rounded bg-white/10 px-1 py-px text-[9px] uppercase tracking-wider">{roleLabel}</span>}
                    <span>{dev.name}</span>
                    {dev.freeBytes > 0 && <span className="opacity-70">{formatBytes(dev.freeBytes)} free</span>}
                  </button>
                )
              })}
              {config.recentPaths?.filter(p => !devices.some(d => d.path === p)).slice(0, 2).map(recent => (
                <button key={recent} type="button" onClick={() => selectRoot(recent)}
                  className={`rounded-full border px-3 py-1 font-mono text-[11px] transition-colors ${
                    config.rootPath === recent
                      ? 'border-accent/40 bg-accent/15 text-accent'
                      : 'border-border/60 bg-elevated/40 text-muted hover:bg-card hover:text-text'
                  }`}>
                  {recent.split('/').pop() || recent}
                </button>
              ))}
            </div>
          )}
        </div>

        {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300" role="alert">{error}</p>}
      </header>

      {section === 'echopod' && <EchoPodPanel devices={devices} rootPath={config.rootPath} scanning={scanning} onEject={ejectDrive} />}

      {/* SECTION 1: DAC LIBRARY */}
      {section === 'library' && (
        !scan ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-border/60 bg-surface/60 py-20 text-center space-y-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/15 text-accent">
              <HardDrive size={24} />
            </div>
            <div>
              <p className="text-sm font-medium text-white">No DAC / DAP Storage Loaded</p>
              <p className="mt-1 max-w-md text-xs text-muted">Plug in your portable player or pick a folder to browse albums, folders, artwork, and hi-res audio tags.</p>
            </div>
            <button type="button" onClick={browseRoot} className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-slate-950 hover:opacity-90">
              Select DAC Folder
            </button>
            {devices.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                {devices.map(dev => (
                  <button key={dev.path} type="button" onClick={() => selectRoot(dev.path)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-elevated/60 px-3 py-1.5 text-xs text-text hover:border-accent/50 hover:text-accent">
                    <HardDrive size={12} />
                    <span>{dev.storageRole === 'sd' ? `SD Card · ${dev.name}` : dev.name}</span>
                    {dev.freeBytes > 0 && <span className="text-muted">({formatBytes(dev.freeBytes)} free)</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className={`grid gap-4 items-start ${showFolderPane ? 'grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)]' : 'grid-cols-1'}`}>
            {/* OPTIONAL LEFT FOLDER TREE SIDEBAR (hidden by default to avoid dead space) */}
            {showFolderPane && (
              <aside className="rounded-xl border border-border/60 bg-surface/60 flex flex-col lg:sticky lg:top-4 max-h-[calc(100vh-220px)]">
                <div className="flex items-center justify-between border-b border-border/50 px-3 py-2.5">
                  <span className="text-[11px] font-display uppercase tracking-wider text-muted">Folders ({summary?.totalFolders || 0})</span>
                  <div className="flex items-center gap-1">
                    <button type="button" title="New folder" onClick={() => setNewFolderOpen(v => !v)}
                      className="rounded-md p-1 text-muted hover:bg-elevated hover:text-text"><FolderPlus size={13} /></button>
                    <button type="button" title="Find empty folders" onClick={() => handlePruneEmpty(true)}
                      className="rounded-md px-2 py-0.5 text-[11px] text-muted hover:bg-elevated hover:text-text">Prune</button>
                  </div>
                </div>

                {newFolderOpen && (
                  <div className="flex gap-1.5 border-b border-border/50 bg-elevated/40 p-2">
                    <input autoFocus value={newFolderName} onChange={e => setNewFolderName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleCreateFolder(); if (e.key === 'Escape') setNewFolderOpen(false) }}
                      placeholder={activeFolder ? `Inside ${activeFolder.split('/').pop()}…` : 'New folder…'}
                      className="min-w-0 flex-1 rounded-lg border border-border/70 bg-base px-2.5 py-1 text-xs text-text outline-none focus:border-accent" />
                    <button type="button" onClick={handleCreateFolder}
                      className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-semibold text-slate-950">Add</button>
                  </div>
                )}

                {prunePreview && (
                  <div className="border-b border-border/50 bg-elevated/60 p-2.5 text-[11px] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-text">{prunePreview.length} empty folder(s)</span>
                      <button type="button" onClick={() => setPrunePreview(null)} className="text-muted hover:text-text"><X size={12} /></button>
                    </div>
                    {prunePreview.length > 0 && (
                      <button type="button" onClick={() => handlePruneEmpty(false)}
                        className="w-full rounded-lg border border-red-500/40 bg-red-500/15 py-1 text-red-300 hover:bg-red-500/25">Remove All Empty</button>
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
                    onDelete={(rel) => deletePaths([rel], { isFolder: true, label: rel })}
                  />
                </div>
              </aside>
            )}

            {/* MAIN CONTENT PANE */}
            <div className="min-w-0 space-y-4">
              {/* Clean Floating Toolbar (no heavy boxed wrapper) */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5 min-w-0 text-xs overflow-x-auto">
                  <button type="button" onClick={() => setShowFolderPane(v => !v)} title="Toggle folder tree"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                      showFolderPane
                        ? 'border-accent/40 bg-accent/15 text-accent'
                        : 'border-border/60 bg-elevated/50 text-muted hover:bg-card hover:text-text'
                    }`}>
                    <PanelLeft size={13} />
                    <span className="hidden sm:inline">Folders</span>
                  </button>
                  <button type="button" onClick={() => { setActiveFolder(''); setPage(0) }}
                    className={`ml-1 shrink-0 font-medium transition-colors ${!activeFolder ? 'text-accent' : 'text-muted hover:text-white'}`}>
                    {scan.tree?.name || 'DAC'}
                  </button>
                  {breadcrumbs.map((crumb, idx) => (
                    <React.Fragment key={crumb.path}>
                      <ChevronRight size={13} className="shrink-0 text-muted/50" />
                      <button type="button" onClick={() => { setActiveFolder(crumb.path); setPage(0) }}
                        className={`shrink-0 truncate max-w-[180px] transition-colors ${idx === breadcrumbs.length - 1 ? 'font-medium text-accent' : 'text-muted hover:text-white'}`}>
                        {crumb.label}
                      </button>
                    </React.Fragment>
                  ))}
                  {activeFolder && (
                    <div className="ml-1.5 inline-flex items-center gap-1 shrink-0">
                      <button type="button" title="Rename this folder"
                        onClick={() => setRenameModal({ from: activeFolder, to: activeFolder })}
                        className="rounded-md p-1 text-muted hover:bg-card hover:text-text">
                        <Pencil size={12} />
                      </button>
                      <button type="button" title="Delete this folder"
                        onClick={() => deletePaths([activeFolder], { isFolder: true, label: activeFolder })}
                        className="rounded-md p-1 text-muted hover:bg-red-500/15 hover:text-red-400">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                  {emptyChildFolders.length > 0 && !query && (
                    <button type="button" onClick={() => setShowEmptyFolders(v => !v)}
                      className="ml-2 shrink-0 rounded-full border border-border/50 bg-elevated/40 px-2 py-0.5 text-[10px] text-muted hover:text-text">
                      {showEmptyFolders ? 'Hide empty' : `+${emptyChildFolders.length} empty`}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 rounded-full border border-border/60 bg-elevated/50 px-3 py-1.5 focus-within:border-accent/60">
                    <Search size={13} className="text-muted shrink-0" />
                    <input value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}
                      placeholder="Filter DAC tracks…"
                      className="w-36 sm:w-48 bg-transparent text-xs text-text outline-none placeholder:text-muted" />
                    {query && <button type="button" onClick={() => setQuery('')} className="text-muted hover:text-text"><X size={12} /></button>}
                  </div>
                  {query.trim() && (
                    <button type="button" onClick={() => openInLokalSearch(query)} title="Search & download this query in Lokal Search"
                      className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/15 px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-accent/25">
                      <Download size={12} /> Find Online
                    </button>
                  )}
                  <select value={tierFilter} onChange={e => { setTierFilter(e.target.value); setPage(0) }}
                    className="rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-text outline-none">
                    <option value="all">All tiers</option>
                    <option value="hires">Hi-Res</option>
                    <option value="lossless">Lossless</option>
                    <option value="high">High</option>
                    <option value="low">Low</option>
                  </select>
                  <div className="inline-flex rounded-lg border border-border/60 bg-elevated/50 p-0.5">
                    <button type="button" title="Grouped by folder" onClick={() => setLayoutMode('tree')}
                      className={`rounded-md p-1.5 transition-colors ${layoutMode === 'tree' ? 'bg-accent/20 text-accent' : 'text-muted hover:text-text'}`}><LayoutGrid size={13} /></button>
                    <button type="button" title="Flat list" onClick={() => setLayoutMode('list')}
                      className={`rounded-md p-1.5 transition-colors ${layoutMode === 'list' ? 'bg-accent/20 text-accent' : 'text-muted hover:text-text'}`}><List size={13} /></button>
                  </div>
                  {!showFolderPane && (
                    <button type="button" title="New folder" onClick={() => setNewFolderOpen(v => !v)}
                      className="rounded-lg border border-border/60 bg-elevated/50 p-1.5 text-muted hover:bg-card hover:text-text">
                      <FolderPlus size={14} />
                    </button>
                  )}
                  <button type="button" disabled={!filteredTracks.length}
                    onClick={() => setPlaylistModal({
                      name: activeFolder ? activeFolder.split('/').pop() : 'DAC Playlist',
                      format: 'm3u8',
                      separator: '/',
                      playlistDir: 'Playlists',
                      tracks: selectedPaths.size ? filteredTracks.filter(t => selectedPaths.has(t.relativePath)) : filteredTracks,
                    })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-text hover:bg-card disabled:opacity-40">
                    <ListMusic size={13} /> M3U ({selectedPaths.size || filteredTracks.length})
                  </button>
                  {selectedPaths.size > 0 && (
                    <>
                      <button type="button" onClick={() => setSelectedPaths(new Set())}
                        className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-muted hover:text-text">
                        <X size={12} /> Clear ({selectedPaths.size})
                      </button>
                      <button type="button" onClick={() => deletePaths([...selectedPaths])}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/25">
                        <Trash2 size={13} /> Delete ({selectedPaths.size})
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Inline New Folder Bar when sidebar is collapsed */}
              {!showFolderPane && newFolderOpen && (
                <div className="flex items-center gap-2 rounded-xl border border-border/60 bg-surface/70 p-2.5">
                  <FolderPlus size={14} className="text-accent shrink-0" />
                  <input autoFocus value={newFolderName} onChange={e => setNewFolderName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleCreateFolder(); if (e.key === 'Escape') setNewFolderOpen(false) }}
                    placeholder={activeFolder ? `New folder inside ${activeFolder}…` : 'New folder name…'}
                    className="min-w-0 flex-1 rounded-lg border border-border/70 bg-base px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent" />
                  <button type="button" onClick={handleCreateFolder}
                    className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950">Create</button>
                  <button type="button" onClick={() => setNewFolderOpen(false)}
                    className="rounded-lg p-1.5 text-muted hover:text-text"><X size={13} /></button>
                </div>
              )}

              {/* Subfolder Cards (only shown when non-redundant) */}
              {showChildFolderCards && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
                  {displayedChildFolders.map(folder => {
                    const thumb = folder.artworkKey ? artworks[folder.artworkKey] : null
                    const qBadge = folderQualityMap.get(folder.relativePath)
                    const isEmpty = (folder.trackCount || 0) === 0
                    return (
                      <div key={folder.relativePath}
                        onClick={() => { setActiveFolder(folder.relativePath); setPage(0) }}
                        className={`group flex items-center gap-3 rounded-xl border border-border/50 bg-card/40 p-2.5 cursor-pointer transition-colors hover:border-accent/40 hover:bg-card/80 ${isEmpty ? 'opacity-60' : ''}`}>
                        <CoverThumb src={thumb} label={folder.name} size={44} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-text group-hover:text-accent">{folder.name}</div>
                          <div className="text-[11px] text-muted tabular-nums">
                            {folder.trackCount} {folder.trackCount === 1 ? 'track' : 'tracks'} · {formatBytes(folder.totalBytes)}
                          </div>
                          {qBadge && (
                            <span className={`mt-1 inline-block rounded-full border px-1.5 py-px font-mono text-[9px] ${tierBadgeClass(qBadge.tier)}`}>
                              {qBadge.label}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
                          onClick={e => e.stopPropagation()}>
                          <button type="button" title="Rename folder"
                            onClick={() => setRenameModal({ from: folder.relativePath, to: folder.relativePath })}
                            className="rounded-md p-1 text-muted hover:bg-elevated hover:text-text">
                            <Pencil size={12} />
                          </button>
                          <button type="button" title="Delete folder"
                            onClick={() => deletePaths([folder.relativePath], { isFolder: true, label: folder.name })}
                            className="rounded-md p-1 text-muted hover:bg-red-500/15 hover:text-red-400">
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Selected Track Detail / Action Inspector Bar */}
              {inspectedTrack && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/35 bg-elevated/80 px-3.5 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <CoverThumb src={inspectedTrack.artworkKey ? artworks[inspectedTrack.artworkKey] : null} label={inspectedTrack.album || inspectedTrack.title} size={44} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-white">{inspectedTrack.title}</span>
                        <span className={`rounded-full border px-2 py-px font-mono text-[10px] ${tierBadgeClass(inspectedTrack.qualityTier)}`}>{inspectedTrack.qualityLabel}</span>
                      </div>
                      <p className="truncate text-[11px] text-muted">{inspectedTrack.artist} — {inspectedTrack.album}{inspectedTrack.year ? ` (${inspectedTrack.year})` : ''}</p>
                      <p className="truncate font-mono text-[10px] text-muted/75">{inspectedTrack.relativePath} · {formatBytes(inspectedTrack.size)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button type="button" onClick={() => playDacTracks([inspectedTrack], 0)}
                      className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950">
                      <Play size={11} fill="currentColor" /> Play
                    </button>
                    <button type="button" onClick={() => openInLokalSearch(inspectedTrack)} title="Find another version in Lokal Search"
                      className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-xs text-text hover:bg-card">
                      <Search size={11} /> Search
                    </button>
                    <button type="button" onClick={() => openTagEditor(inspectedTrack)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-xs text-text hover:bg-card">
                      <Pencil size={11} /> Tags
                    </button>
                    <button type="button" onClick={() => setRenameModal({ from: inspectedTrack.relativePath, to: inspectedTrack.relativePath })}
                      className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-xs text-text hover:bg-card">
                      <Folder size={11} /> Move
                    </button>
                    <button type="button" onClick={() => deletePaths([inspectedTrack.relativePath])}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/20">
                      <Trash2 size={11} /> Delete
                    </button>
                    <button type="button" onClick={() => setInspectedTrack(null)} className="rounded-lg p-1 text-muted hover:text-text"><X size={14} /></button>
                  </div>
                </div>
              )}

              {/* Tracks Browser: Grouped OR Flat List */}
              {layoutMode === 'tree' ? (
                <div className="space-y-3">
                  {groupedTracks.map(([folderKey, groupItems]) => {
                    const isCollapsed = collapsedGroups.has(folderKey)
                    const folderArt = groupItems.find(t => t.artworkKey)?.artworkKey
                    const groupBytes = groupItems.reduce((sum, t) => sum + (t.size || 0), 0)
                    return (
                      <section key={folderKey || '__root__'} className="rounded-2xl border border-border/50 bg-surface/50 overflow-hidden">
                        <div
                          onClick={() => toggleGroupCollapse(folderKey)}
                          className="flex items-center justify-between gap-2 bg-elevated/45 px-4 py-2.5 cursor-pointer transition-colors hover:bg-elevated/75"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-xs text-muted w-3">{isCollapsed ? '▸' : '▾'}</span>
                            <CoverThumb src={folderArt ? artworks[folderArt] : null} label={folderKey || scan.tree?.name} size={28} />
                            <span className="truncate text-sm font-medium text-white">
                              {folderKey || `${scan.tree?.name || 'DAC'} (Root)`}
                            </span>
                            <span className="shrink-0 text-xs text-muted tabular-nums">
                              {groupItems.length} {groupItems.length === 1 ? 'track' : 'tracks'} · {formatBytes(groupBytes)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                            <button type="button" onClick={() => playDacTracks(groupItems, 0)}
                              className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-surface/80 px-3 py-1 text-[11px] font-medium text-text hover:border-accent/50 hover:text-accent">
                              <Play size={10} fill="currentColor" /> Play
                            </button>
                            {folderKey && activeFolder !== folderKey && (
                              <button type="button" onClick={() => { setActiveFolder(folderKey); setPage(0) }}
                                className="rounded-full border border-border/60 bg-surface/80 px-2.5 py-1 text-[11px] text-muted hover:text-text">
                                Open
                              </button>
                            )}
                            {folderKey && (
                              <>
                                <button type="button" title="Rename folder"
                                  onClick={() => setRenameModal({ from: folderKey, to: folderKey })}
                                  className="rounded-full border border-border/50 bg-surface/60 p-1.5 text-muted hover:bg-card hover:text-text">
                                  <Pencil size={11} />
                                </button>
                                <button type="button" title="Delete folder"
                                  onClick={() => deletePaths([folderKey], { isFolder: true, label: folderKey })}
                                  className="rounded-full border border-border/50 bg-surface/60 p-1.5 text-muted hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-400">
                                  <Trash2 size={11} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {!isCollapsed && (
                          <div className="p-1.5 space-y-0.5">
                            {groupItems.map((tr, idx) => {
                              const art = tr.artworkKey ? artworks[tr.artworkKey] : null
                              const isInspected = inspectedTrack?.relativePath === tr.relativePath
                              return (
                                <div key={tr.relativePath}
                                  onClick={() => setInspectedTrack(tr)}
                                  className={`group flex items-center gap-3 rounded-lg px-2.5 py-2 text-xs cursor-pointer transition-colors ${isInspected ? 'bg-accent/10' : 'hover:bg-white/[0.04]'}`}>
                                  <div onClick={e => e.stopPropagation()}>
                                    <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                                      checked={selectedPaths.has(tr.relativePath)}
                                      onChange={() => toggleSelectPath(tr.relativePath)} />
                                  </div>
                                  <div className="relative shrink-0" onClick={e => { e.stopPropagation(); playDacTracks(groupItems, idx) }}>
                                    <CoverThumb src={art} label={tr.album || tr.artist || tr.title} size={36} />
                                    <span className="absolute inset-0 hidden group-hover:flex items-center justify-center rounded-md bg-black/60 text-white">
                                      <Play size={13} fill="currentColor" />
                                    </span>
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[13px] font-medium text-text">{tr.title}</div>
                                    <div className="truncate text-[11px] text-muted">{tr.artist}{tr.album && tr.album !== tr.artist ? ` · ${tr.album}` : ''}</div>
                                  </div>
                                  <span className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>
                                    {tr.qualityLabel}
                                  </span>
                                  <span className="hidden sm:inline shrink-0 w-11 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</span>
                                  <span className="hidden md:inline shrink-0 w-16 text-right tabular-nums text-muted">{formatBytes(tr.size)}</span>
                                  <div className="flex items-center gap-0.5 shrink-0 opacity-35 transition-opacity group-hover:opacity-100 focus-within:opacity-100" onClick={e => e.stopPropagation()}>
                                    <button type="button" title="Edit tags" onClick={() => openTagEditor(tr)}
                                      className="rounded-md p-1.5 text-muted hover:bg-card hover:text-text"><Pencil size={12} /></button>
                                    <button type="button" title="Rename / move" onClick={() => setRenameModal({ from: tr.relativePath, to: tr.relativePath })}
                                      className="rounded-md p-1.5 text-muted hover:bg-card hover:text-text"><Folder size={12} /></button>
                                    <button type="button" title="Delete" onClick={() => deletePaths([tr.relativePath])}
                                      className="rounded-md p-1.5 text-muted hover:bg-card hover:text-red-400"><Trash2 size={12} /></button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </section>
                    )
                  })}
                  {!groupedTracks.length && (
                    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-border/50 bg-surface/50 py-12 text-center text-xs text-muted">
                      <p>No matching tracks on this DAC{query.trim() ? ` for “${query.trim()}”` : ''}.</p>
                      {query.trim() && (
                        <button type="button" onClick={() => openInLokalSearch(query)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-3.5 py-1.5 text-xs font-medium text-accent hover:bg-accent/25">
                          <Search size={13} /> Search “{query.trim()}” in Lokal Search
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-border/50 bg-surface/50">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-border/50 bg-elevated/40 text-[10px] font-display uppercase tracking-wider text-muted">
                      <tr>
                        <th className="w-9 px-3 py-2.5">
                          <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                            checked={visibleTracks.length > 0 && visibleTracks.every(t => selectedPaths.has(t.relativePath))}
                            onChange={toggleSelectAllVisible} />
                        </th>
                        <th className="px-2 py-2.5">Track</th>
                        <th className="hidden md:table-cell px-2 py-2.5">Album / Folder</th>
                        <th className="px-2 py-2.5">Audio</th>
                        <th className="px-2 py-2.5 text-right">Time</th>
                        <th className="hidden sm:table-cell px-2 py-2.5 text-right">Size</th>
                        <th className="px-3 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/30">
                      {visibleTracks.map((tr, idx) => {
                        const art = tr.artworkKey ? artworks[tr.artworkKey] : null
                        const isInspected = inspectedTrack?.relativePath === tr.relativePath
                        return (
                          <tr key={tr.relativePath}
                            onClick={() => setInspectedTrack(tr)}
                            className={`group cursor-pointer transition-colors ${isInspected ? 'bg-accent/10' : 'hover:bg-white/[0.04]'}`}>
                            <td className="px-3 py-2" onClick={e => e.stopPropagation()}>
                              <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                                checked={selectedPaths.has(tr.relativePath)}
                                onChange={() => toggleSelectPath(tr.relativePath)} />
                            </td>
                            <td className="max-w-[320px] px-2 py-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="relative shrink-0" onClick={e => { e.stopPropagation(); playDacTracks(visibleTracks, idx) }}>
                                  <CoverThumb src={art} label={tr.album || tr.artist || tr.title} size={36} />
                                  <span className="absolute inset-0 hidden group-hover:flex items-center justify-center rounded-md bg-black/60 text-white">
                                    <Play size={13} fill="currentColor" />
                                  </span>
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-medium text-text">{tr.title}</div>
                                  <div className="truncate text-[11px] text-muted">{tr.artist}</div>
                                </div>
                              </div>
                            </td>
                            <td className="hidden md:table-cell max-w-[200px] px-2 py-2">
                              <div className="truncate text-text/90">{tr.album}</div>
                              <div className="truncate font-mono text-[10px] text-muted/75">{tr.folder || '/'}</div>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2">
                              <span className={`inline-block rounded-full border px-2 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>
                                {tr.qualityLabel}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</td>
                            <td className="hidden sm:table-cell whitespace-nowrap px-2 py-2 text-right tabular-nums text-muted">{formatBytes(tr.size)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right" onClick={e => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-0.5 opacity-35 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <button type="button" title="Edit tags" onClick={() => openTagEditor(tr)}
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-text"><Pencil size={12} /></button>
                                <button type="button" title="Rename / move" onClick={() => setRenameModal({ from: tr.relativePath, to: tr.relativePath })}
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-text"><Folder size={12} /></button>
                                <button type="button" title="Delete" onClick={() => deletePaths([tr.relativePath])}
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-red-400"><Trash2 size={12} /></button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                      {!visibleTracks.length && (
                        <tr>
                          <td colSpan={7} className="py-12 text-center text-muted">
                            <div className="flex flex-col items-center gap-3">
                              <span>No matching tracks on this DAC{query.trim() ? ` for “${query.trim()}”` : ''}.</span>
                              {query.trim() && (
                                <button type="button" onClick={() => openInLokalSearch(query)}
                                  className="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-3.5 py-1.5 text-xs font-medium text-accent hover:bg-accent/25">
                                  <Search size={13} /> Search “{query.trim()}” in Lokal Search
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filteredTracks.length)} of {filteredTracks.length}</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" disabled={page <= 0} onClick={() => setPage(p => Math.max(0, p - 1))}
                      className="rounded-lg border border-border/60 bg-elevated/50 px-3 py-1 hover:text-text disabled:opacity-40">Prev</button>
                    <span className="px-2 py-1 tabular-nums">{page + 1} / {totalPages}</span>
                    <button type="button" disabled={page >= totalPages - 1} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                      className="rounded-lg border border-border/60 bg-elevated/50 px-3 py-1 hover:text-text disabled:opacity-40">Next</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      )}

      {/* SECTION 2: REORGANIZE & SMART ARTIST SORT */}
      {section === 'reorganize' && (
        <div className="space-y-4">
          <div className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-elevated/50 p-1">
            <button type="button" onClick={() => setReorgMode('smart')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${reorgMode === 'smart' ? 'bg-accent/20 text-accent' : 'text-muted hover:text-white'}`}>
              Smart Sort by Artist (Preserve Folders)
            </button>
            <button type="button" onClick={() => setReorgMode('template')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${reorgMode === 'template' ? 'bg-accent/20 text-accent' : 'text-muted hover:text-white'}`}>
              Template Reorganize (All Tracks)
            </button>
          </div>

          {reorgMode === 'smart' ? (
            <div className="space-y-4">
              <div className="rounded-2xl border border-border/60 bg-surface/60 p-5 space-y-3.5">
                <div className="flex items-center gap-2 text-xs text-emerald-300">
                  <ShieldCheck size={15} />
                  <span>Gathers loose or misplaced songs into matching existing artist folders (e.g. Ibán → Iban, Jaloner) or groups repeated loose artists (e.g. Metrika) without touching your other folders.</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-xs text-text cursor-pointer">
                    <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                      checked={!smartSortOnlyExisting}
                      onChange={e => {
                        const onlyEx = !e.target.checked
                        setSmartSortOnlyExisting(onlyEx)
                        if (smartSortPlan) void previewSmartSort(onlyEx)
                      }} />
                    Also create an artist subfolder when 2+ loose tracks share the same artist
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={!scan?.tracks?.length} onClick={() => previewSmartSort()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">
                      <Wand2 size={13} /> Scan &amp; Preview Sort
                    </button>
                  </div>
                </div>

                {/* T3Code AI Review Placement Bar */}
                <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
                  <Sparkles size={13} className="text-accent shrink-0" />
                  <span className="text-[11px] font-medium text-text">AI Review (T3Code):</span>
                  <T3ModelPicker providers={t3Providers} value={t3ModelKey} loading={t3LoadingModels} 
                    onChange={key => { setT3ModelKey(key); try { localStorage.setItem(T3_MODEL_STORAGE_KEY, key) } catch {} }} />
                  <button type="button" onClick={refreshT3Models} disabled={t3LoadingModels} title="Refresh T3Code models"
                    className="rounded-lg border border-border/60 bg-elevated/50 p-1.5 text-muted hover:text-text disabled:opacity-40">
                    <RefreshCw size={12} className={t3LoadingModels ? 'animate-spin' : ''} />
                  </button>
                  <button type="button" disabled={t3Busy || !scan?.tracks?.length || !t3ModelKey} onClick={reviewDacPlacementWithT3}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/25 disabled:opacity-40">
                    {t3Busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    {t3Busy ? 'Asking AI…' : 'Review Placement with AI'}
                  </button>
                  {t3Error && <span className="text-[11px] text-amber-300">{t3Error}</span>}
                </div>
              </div>

              {smartSortPlan && (
                <div className="space-y-3 rounded-2xl border border-border/60 bg-surface/60 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-text">
                      <strong>{smartSortPlan.operations.filter(op => !smartSortDisabled.has(op.relativeFrom)).length}</strong> track(s) to sort · <strong>{smartSortPlan.unchanged}</strong> already organized
                    </span>
                    {smartSortPlan.operations.length > 0 && (
                      <button type="button"
                        disabled={reorgBusy || !smartSortPlan.operations.some(op => !smartSortDisabled.has(op.relativeFrom))}
                        onClick={executeSmartSort}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50">
                        <Check size={13} /> {reorgBusy ? 'Sorting…' : `Apply ${smartSortPlan.operations.filter(op => !smartSortDisabled.has(op.relativeFrom)).length} Move(s)`}
                      </button>
                    )}
                  </div>
                  {smartSortPlan.operations.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted">Everything on this DAC is already sorted cleanly.</p>
                  ) : (
                    <div className="max-h-[32rem] overflow-y-auto space-y-2 rounded-xl border border-border/60 bg-base p-2">
                      {smartSortGroups.map(group => {
                        const selectedCount = group.ops.filter(op => !smartSortDisabled.has(op.relativeFrom)).length
                        const allOn = selectedCount === group.ops.length
                        const collapsed = smartSortCollapsed.has(group.folder)
                        return (
                          <section key={group.folder || '__root__'} className="rounded-xl border border-border/50 bg-surface/50 overflow-hidden">
                            <div className="flex items-center gap-2.5 bg-elevated/45 px-3 py-2 text-xs">
                              <input type="checkbox" className="selection-checkbox h-3.5 w-3.5 shrink-0"
                                ref={el => { if (el) el.indeterminate = selectedCount > 0 && !allOn }}
                                checked={allOn}
                                title={allOn ? 'Deselect this whole group' : 'Select this whole group'}
                                onChange={() => setSmartSortDisabled(prev => {
                                  const next = new Set(prev)
                                  group.ops.forEach(op => { if (allOn) next.add(op.relativeFrom); else next.delete(op.relativeFrom) })
                                  return next
                                })} />
                              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                onClick={() => setSmartSortCollapsed(prev => {
                                  const next = new Set(prev)
                                  if (next.has(group.folder)) next.delete(group.folder); else next.add(group.folder)
                                  return next
                                })}>
                                <span className="w-3 text-muted">{collapsed ? '▸' : '▾'}</span>
                                <Folder size={13} className="shrink-0 text-accent" />
                                <span className="truncate font-medium text-white">{group.folder || '(DAC Root)'}</span>
                                <span className="shrink-0 tabular-nums text-muted">{selectedCount}/{group.ops.length} track(s)</span>
                              </button>
                            </div>
                            {!collapsed && (
                              <div className="divide-y divide-border/35">
                                {group.ops.map(op => {
                                  const disabled = smartSortDisabled.has(op.relativeFrom)
                                  const folderVal = smartSortTargets[op.relativeFrom] !== undefined ? smartSortTargets[op.relativeFrom] : op.targetFolder
                                  const existingList = smartSortPlan.existingFolders || []
                                  const exactExisting = existingList.includes(folderVal)
                                  return (
                                    <div key={op.relativeFrom} className={`flex flex-wrap items-center justify-between gap-2.5 p-2.5 pl-8 text-xs ${disabled ? 'opacity-45' : ''}`}>
                                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                        <input type="checkbox" className="selection-checkbox mt-0.5 h-3.5 w-3.5 shrink-0"
                                          checked={!disabled}
                                          onChange={() => setSmartSortDisabled(prev => {
                                            const next = new Set(prev)
                                            if (next.has(op.relativeFrom)) next.delete(op.relativeFrom)
                                            else next.add(op.relativeFrom)
                                            return next
                                          })} />
                                        <div className="min-w-0">
                                          <div className="truncate font-mono text-[11px] text-muted">{op.relativeFrom}</div>
                                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                            <span className={`rounded-full border px-1.5 py-px text-[9px] font-medium ${
                                              op.willCreateFolder && !exactExisting
                                                ? 'border-amber-400/40 bg-amber-400/10 text-amber-300'
                                                : 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300'
                                            }`}>{op.reason}</span>
                                            <span className="truncate font-mono text-[11px] text-emerald-300">→ {folderVal ? `${folderVal}/${op.fileName}` : op.fileName}</span>
                                          </div>
                                        </div>
                                      </div>
                                      <select
                                        value={exactExisting ? folderVal : '__custom__'}
                                        onChange={e => { if (e.target.value !== '__custom__') setSmartSortTargets(prev => ({ ...prev, [op.relativeFrom]: e.target.value })) }}
                                        className="max-w-[200px] rounded-md border border-border/60 bg-elevated px-2 py-1 text-[11px] text-text outline-none focus:border-accent">
                                        <option value="__custom__">Target: {folderVal || '(Root)'}</option>
                                        {existingList.map(f => <option key={f} value={f}>{f}</option>)}
                                      </select>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </section>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl border border-border/60 bg-surface/60 p-5 space-y-3.5">
                <div className="flex items-center gap-2 text-xs text-emerald-300">
                  <ShieldCheck size={15} />
                  <span>FAT32/exFAT-safe filenames · Strict DAC root confinement · Mandatory dry-run preview before moving any file</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(config.presets || []).map(p => (
                    <button key={p.id} type="button" onClick={() => { setTemplate(p.template); setReorgPlan(null) }}
                      className={`rounded-full border px-3 py-1 text-xs transition-colors ${template === p.template ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/50 text-muted hover:text-text'}`}>
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input value={template} onChange={e => { setTemplate(e.target.value); setReorgPlan(null) }}
                    className="flex-1 min-w-[260px] rounded-lg border border-border/70 bg-base px-3 py-2 font-mono text-xs text-text outline-none focus:border-accent"
                    placeholder="{artist}/{album}/{track} - {title}" />
                  <button type="button" disabled={!scan?.tracks?.length} onClick={previewReorganize}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">
                    <Wand2 size={13} /> Preview Changes
                  </button>
                </div>
                <p className="text-[11px] text-muted">
                  Tokens: <code className="text-text">{'{artist}'}</code>, <code className="text-text">{'{album_artist}'}</code>, <code className="text-text">{'{album}'}</code>, <code className="text-text">{'{track}'}</code>, <code className="text-text">{'{disc}'}</code>, <code className="text-text">{'{title}'}</code>, <code className="text-text">{'{year}'}</code>, <code className="text-text">{'{genre}'}</code>, <code className="text-text">{'{format}'}</code>
                </p>
              </div>

              {reorgPlan && (
                <div className="space-y-3 rounded-2xl border border-border/60 bg-surface/60 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-text">
                      <strong>{reorgPlan.operations.length}</strong> file(s) will move · <strong>{reorgPlan.unchanged}</strong> already match
                    </span>
                    {reorgPlan.operations.length > 0 && (
                      <button type="button" disabled={reorgBusy} onClick={executeReorganize}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50">
                        <Check size={13} /> {reorgBusy ? 'Moving files…' : `Apply ${reorgPlan.operations.length} Move(s)`}
                      </button>
                    )}
                  </div>
                  {reorgPlan.operations.length > 0 && (
                    <div className="max-h-80 overflow-y-auto rounded-xl border border-border/60">
                      <table className="w-full text-left text-[11px] font-mono">
                        <thead className="bg-elevated/60 text-muted">
                          <tr><th className="px-3 py-2">Current Path</th><th className="px-3 py-2">New Path</th></tr>
                        </thead>
                        <tbody className="divide-y divide-border/35">
                          {reorgPlan.operations.slice(0, 200).map(op => (
                            <tr key={op.relativeFrom}>
                              <td className="px-3 py-1.5 text-muted">{op.relativeFrom}</td>
                              <td className="px-3 py-1.5 text-emerald-300">{op.relativeTo}</td>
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
        </div>
      )}

      {/* SECTION 3: DUPLICATES */}
      {section === 'duplicates' && (
        <div className="space-y-3">
          {!scan?.duplicates?.length ? (
            <div className="rounded-2xl border border-border/50 bg-surface/50 py-14 text-center text-xs text-muted">
              No duplicate tracks detected on the DAC.
            </div>
          ) : (() => {
            const allLowerQuality = scan.duplicates.flatMap(g => g.tracks.slice(1).map(t => t.relativePath))
            const authorCopiesWithPlaylist = scan.duplicates.flatMap(g => {
              const hasPl = g.tracks.some(t => isPlaylistPath(t.relativePath))
              if (!hasPl) return []
              return g.tracks.filter(t => !isPlaylistPath(t.relativePath)).map(t => t.relativePath)
            })
            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-border/60 bg-surface/60 p-3.5 text-xs">
                  <div className="text-muted">
                    <strong className="text-text">{scan.duplicates.length}</strong> duplicate group(s) on DAC · Tip: since DAP firmware filters by Artist tag, keeping only the playlist copy avoids artist-view duplicates.
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {authorCopiesWithPlaylist.length > 0 && (
                      <button type="button"
                        onClick={() => deletePaths(authorCopiesWithPlaylist)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/25">
                        <Trash2 size={12} /> Keep Playlist Copies (Remove {authorCopiesWithPlaylist.length} Author Copy)
                      </button>
                    )}
                    <button type="button"
                      onClick={() => deletePaths(allLowerQuality)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/25">
                      <Trash2 size={12} /> Remove All {allLowerQuality.length} Lower-Quality Copies
                    </button>
                  </div>
                </div>

                {scan.duplicates.map(group => {
                  const nonPlaylistCopies = group.tracks.some(t => isPlaylistPath(t.relativePath))
                    ? group.tracks.filter(t => !isPlaylistPath(t.relativePath)).map(t => t.relativePath)
                    : []
                  return (
                    <div key={group.key} className="rounded-2xl border border-border/60 bg-surface/60 p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2.5">
                          <CoverThumb src={group.tracks[0]?.artworkKey ? artworks[group.tracks[0].artworkKey] : null} label={group.title} size={36} />
                          <div>
                            <span className="font-semibold text-white">{group.title}</span>
                            <span className="text-muted"> — {group.artist}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {nonPlaylistCopies.length > 0 && (
                            <button type="button"
                              onClick={() => deletePaths(nonPlaylistCopies)}
                              className="rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-accent/25">
                              Keep Playlist Copy (Delete Author Copy)
                            </button>
                          )}
                          <button type="button"
                            onClick={() => deletePaths(group.tracks.slice(1).map(t => t.relativePath))}
                            className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/25">
                            Remove {group.tracks.length - 1} Lower-Quality
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1">
                        {group.tracks.map((tr, idx) => (
                          <div key={tr.relativePath} className="flex items-center justify-between gap-2 rounded-lg bg-base/70 px-3 py-2 text-[11px]">
                            <div className="min-w-0 flex-1 truncate font-mono text-muted">
                              {idx === 0 && <span className="mr-2 rounded-full bg-emerald-500/20 px-2 py-0.5 font-sans text-[10px] text-emerald-300">Best</span>}
                              {isPlaylistPath(tr.relativePath) && <span className="mr-2 rounded-full bg-sky-500/20 px-2 py-0.5 font-sans text-[10px] text-sky-300">Playlist</span>}
                              {tr.relativePath}
                            </div>
                            <span className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] ${tierBadgeClass(tr.qualityTier)}`}>{tr.qualityLabel}</span>
                            <span className="shrink-0 tabular-nums text-muted">{formatBytes(tr.size)}</span>
                            <button type="button" title="Delete this copy"
                              onClick={() => deletePaths([tr.relativePath])}
                              className="shrink-0 rounded-md p-1 text-muted hover:bg-red-500/15 hover:text-red-400">
                              <Trash2 size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </>
            )
          })()}
        </div>
      )}

      {/* SECTION 4: SPOTIFY OAUTH PKCE & SYNC */}
      {section === 'spotify' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-border/60 bg-surface/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <p className="text-sm font-semibold text-white">Spotify Sync (OAuth 2.0 + PKCE)</p>
                <p className="mt-0.5 text-muted">Match Liked Songs, Playlists, and Albums against your DAC and Local Library — download missing tracks directly through Lokal.</p>
              </div>
              {spStatus.connected ? (
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-3 py-1 text-xs text-emerald-300">
                    Connected{spStatus.profile?.displayName ? `: ${spStatus.profile.displayName}` : ''}
                  </span>
                  <button type="button" onClick={handleSpotifyDisconnect}
                    className="rounded-lg border border-border/70 bg-elevated/60 px-3 py-1.5 text-xs text-muted hover:text-text">Disconnect</button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {spConnecting ? (
                    <button type="button" onClick={() => { api.spotifyOauthCancelConnect(); setSpConnecting(false) }}
                      className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-1.5 text-xs text-red-300">Cancel Sign-In</button>
                  ) : (
                    <button type="button" onClick={handleSpotifyConnect} disabled={!spClientId.trim()}
                      className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">
                      Sign In with Spotify
                    </button>
                  )}
                </div>
              )}
            </div>

            {!spStatus.connected && (
              <div className="grid gap-3 sm:grid-cols-3 pt-1">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-muted mb-1">Spotify Developer App Client ID</label>
                  <input value={spClientId} onChange={e => setSpClientId(e.target.value)}
                    placeholder="Paste Client ID from developer.spotify.com/dashboard"
                    className="w-full rounded-lg border border-border/70 bg-base px-3 py-2 font-mono text-xs text-text outline-none focus:border-accent" />
                </div>
                <div>
                  <label className="block text-[11px] text-muted mb-1">Loopback Redirect URI</label>
                  <div className="flex items-center gap-1.5">
                    <input readOnly value={`http://127.0.0.1:${spPort}/login`}
                      className="w-full rounded-lg border border-border/70 bg-elevated/60 px-2.5 py-2 font-mono text-[11px] text-muted" />
                    <button type="button" title="Copy redirect URI"
                      onClick={() => { navigator.clipboard?.writeText(`http://127.0.0.1:${spPort}/login`); showToast('Copied Redirect URI') }}
                      className="rounded-lg border border-border/70 bg-elevated/60 p-2 text-muted hover:text-text"><Copy size={13} /></button>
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
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${spSubTab === 'liked' ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/40 text-muted hover:text-text'}`}>
                    <Heart size={12} /> Liked Songs
                  </button>
                  <button type="button" onClick={() => { setSpSubTab('playlists'); void loadSpotifyPlaylists() }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${spSubTab === 'playlists' ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/40 text-muted hover:text-text'}`}>
                    <ListMusic size={12} /> Playlists
                  </button>
                  <button type="button" onClick={() => { setSpSubTab('albums'); void loadSpotifyAlbums() }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${spSubTab === 'albums' ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/40 text-muted hover:text-text'}`}>
                    <Disc size={12} /> Saved Albums
                  </button>
                  <button type="button" onClick={() => setSpSubTab('search')}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${spSubTab === 'search' ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/40 text-muted hover:text-text'}`}>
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
                    placeholder="Search Spotify tracks…"
                    className="flex-1 rounded-lg border border-border/70 bg-surface/60 px-3 py-2 text-xs text-text outline-none focus:border-accent" />
                  <button type="submit" disabled={spLoading || !spSearchQuery.trim()}
                    className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Search</button>
                </form>
              )}

              {spSubTab === 'playlists' && spPlaylists.length > 0 && (
                <div className="grid max-h-52 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                  {spPlaylists.map(pl => (
                    <button key={pl.id} type="button" onClick={() => openSpotifyPlaylist(pl)}
                      className={`flex items-center gap-2.5 rounded-xl border p-2 text-left text-xs transition-colors ${spActivePlaylist?.id === pl.id ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/50 bg-card/40 text-text hover:bg-card'}`}>
                      <CoverThumb src={pl.thumbnail} label={pl.name} size={34} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{pl.name}</div>
                        <div className="text-[10px] text-muted tabular-nums">{pl.total} tracks</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {spSubTab === 'albums' && spAlbums.length > 0 && (
                <div className="grid max-h-52 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                  {spAlbums.map(al => (
                    <button key={al.id} type="button" onClick={() => openSpotifyAlbum(al)}
                      className={`flex items-center gap-2.5 rounded-xl border p-2 text-left text-xs transition-colors ${spActivePlaylist?.id === al.id ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/50 bg-card/40 text-text hover:bg-card'}`}>
                      <CoverThumb src={al.thumbnail} label={al.name} size={34} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{al.name}</div>
                        <div className="truncate text-[10px] text-muted">{al.artist}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {spTracks.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-border/50 bg-surface/60 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        ['all', `All (${spStats.total})`],
                        ['on_dac', `On DAC (${spStats.onDac}${spStats.onDacLossy ? ` · ${spStats.onDacLossy} lossy` : ''})`],
                        ['in_local', `In Local (${spStats.inLocalOnly})`],
                        ['missing', `Missing (${spStats.missing})`],
                      ].map(([key, label]) => (
                        <button key={key} type="button" onClick={() => { setSpStatusFilter(key); setSpPage(0) }}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${spStatusFilter === key ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/50 bg-elevated/40 text-muted hover:text-text'}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button type="button"
                        disabled={spDownloading || !selectedMissingSpotifyTracks.length}
                        onClick={() => downloadMissingTracks(selectedMissingSpotifyTracks)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-accent/45 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/25 disabled:opacity-40">
                        {spDownloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                        {spDownloading ? 'Queuing…' : `Download Missing (${selectedMissingSpotifyTracks.length})`}
                      </button>
                      <button type="button" onClick={previewSyncToDac}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 hover:opacity-90">
                        <Upload size={13} /> Sync Local → DAC ({selectedLocalSpotifyTracks.length})
                      </button>
                      {spSelectedIds.size > 0 && selectedOnDacSpotifyTracks.length > 0 && (
                        <button type="button"
                          onClick={() => deletePaths(selectedOnDacSpotifyTracks.map(t => t.dacMatch.relativePath))}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/25">
                          <Trash2 size={12} /> Remove from DAC ({selectedOnDacSpotifyTracks.length})
                        </button>
                      )}
                      <button type="button" onClick={() => {
                        const onDac = selectedSpotifyTracks.filter(t => t.dacMatch?.relativePath).map(t => ({
                          relativePath: t.dacMatch.relativePath, title: t.title, artist: t.artist, duration: t.duration,
                        }))
                        if (!onDac.length) { showToast('No tracks in selection are on the DAC yet.'); return }
                        setPlaylistModal({ name: spActivePlaylist?.name || 'Spotify Liked on DAC', format: 'm3u8', separator: '/', playlistDir: 'Playlists', tracks: onDac })
                      }}
                        className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-text hover:bg-card">
                        <ListMusic size={12} /> M3U
                      </button>
                      <button type="button" onClick={async () => {
                        const res = await api.spotifyOauthExportList({ tracks: selectedSpotifyTracks, format: 'csv', suggestedName: spActivePlaylist?.name || 'spotify-liked' })
                        if (res?.ok) showToast(`Exported ${res.count} tracks to CSV`)
                      }}
                        className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-muted hover:text-text">
                        <FileDown size={12} /> CSV
                      </button>
                      <button type="button" onClick={async () => {
                        const res = await api.spotifyOauthExportList({ tracks: selectedSpotifyTracks, format: 'json', suggestedName: spActivePlaylist?.name || 'spotify-liked' })
                        if (res?.ok) showToast(`Exported ${res.count} tracks to JSON`)
                      }}
                        className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-xs text-muted hover:text-text">
                        <FileDown size={12} /> JSON
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-1 min-w-[200px] items-center gap-1.5 rounded-full border border-border/60 bg-elevated/50 px-3 py-1.5 focus-within:border-accent/60">
                      <Search size={13} className="text-muted shrink-0" />
                      <input value={spFilterText} onChange={e => { setSpFilterText(e.target.value); setSpPage(0) }}
                        placeholder="Filter loaded Spotify tracks…"
                        className="flex-1 bg-transparent text-xs text-text outline-none placeholder:text-muted" />
                      {spFilterText && <button type="button" onClick={() => setSpFilterText('')} className="text-muted hover:text-text"><X size={12} /></button>}
                    </div>
                    <button type="button" onClick={() => setSpSelectedIds(new Set(filteredSpotifyTracks.filter(t => t.matchStatus === 'in_local').map(t => t.id)))}
                      className="rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-[11px] text-muted hover:text-text">
                      Select Local
                    </button>
                    <button type="button" onClick={() => setSpSelectedIds(new Set(filteredSpotifyTracks.filter(t => t.matchStatus === 'missing').map(t => t.id)))}
                      className="rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-[11px] text-muted hover:text-text">
                      Select Missing
                    </button>
                    {spSelectedIds.size > 0 && (
                      <button type="button" onClick={() => setSpSelectedIds(new Set())}
                        className="rounded-lg border border-border/60 bg-elevated/50 px-2.5 py-1.5 text-[11px] text-muted hover:text-text">
                        Clear ({spSelectedIds.size})
                      </button>
                    )}
                  </div>

                  <div className="overflow-x-auto rounded-2xl border border-border/50 bg-surface/50">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="border-b border-border/50 bg-elevated/40 text-[10px] font-display uppercase tracking-wider text-muted">
                        <tr>
                          <th className="w-9 px-3 py-2.5">
                            <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                              checked={visibleSpotifyTracks.length > 0 && visibleSpotifyTracks.every(t => spSelectedIds.has(t.id))}
                              onChange={() => {
                                const anySelected = visibleSpotifyTracks.some(t => spSelectedIds.has(t.id))
                                setSpSelectedIds(prev => {
                                  if (anySelected) {
                                    const next = new Set(prev)
                                    visibleSpotifyTracks.forEach(t => next.delete(t.id))
                                    return next
                                  }
                                  const next = new Set(prev)
                                  visibleSpotifyTracks.forEach(t => next.add(t.id))
                                  return next
                                })
                              }} />
                          </th>
                          <th className="px-2 py-2.5">Track</th>
                          <th className="hidden md:table-cell px-2 py-2.5">Album</th>
                          <th className="px-2 py-2.5">Status</th>
                          <th className="px-2 py-2.5 text-right">Time</th>
                          <th className="px-3 py-2.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/30">
                        {visibleSpotifyTracks.map(tr => {
                          const badge = matchBadge(tr.matchStatus)
                          const isRowDownloading = downloadingIds.has(tr.id)
                          return (
                            <tr key={tr.id}
                              onDoubleClick={() => void playSpotifyTrack(tr)}
                              className={`group transition-colors ${spNotFound.has(tr.id) && tr.matchStatus === 'missing' ? 'bg-red-500/10 hover:bg-red-500/15 shadow-[inset_3px_0_0_rgba(248,113,113,0.7)]' : 'hover:bg-white/[0.04]'}`}
                              title={spNotFound.has(tr.id) && tr.matchStatus === 'missing' ? 'Not found on your download sources — add this one manually' : undefined}>
                              <td className="px-3 py-2" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                                <input type="checkbox" className="selection-checkbox h-3.5 w-3.5"
                                  checked={spSelectedIds.has(tr.id)}
                                  onChange={() => setSpSelectedIds(prev => {
                                    const next = new Set(prev)
                                    if (next.has(tr.id)) next.delete(tr.id)
                                    else next.add(tr.id)
                                    return next
                                  })} />
                              </td>
                              <td className="max-w-[280px] px-2 py-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <button type="button"
                                    onClick={() => void playSpotifyTrack(tr)}
                                    title={tr.dacMatch ? 'Play DAC copy' : tr.localMatch ? 'Play local copy' : 'Preview via Lokal online sources'}
                                    className="relative shrink-0 rounded-md focus:outline-none">
                                    <CoverThumb src={tr.artwork} label={tr.album || tr.artist || tr.title} size={36} />
                                    <span className="absolute inset-0 hidden group-hover:flex items-center justify-center rounded-md bg-black/60 text-white">
                                      <Play size={13} fill="currentColor" />
                                    </span>
                                  </button>
                                  <div className="min-w-0">
                                    <div className="truncate text-[13px] font-medium text-text">{tr.title}</div>
                                    <div className="truncate text-[11px] text-muted">{tr.artist}</div>
                                  </div>
                                </div>
                              </td>
                              <td className="hidden md:table-cell max-w-[180px] truncate px-2 py-2 text-muted">{tr.album}</td>
                              <td className="whitespace-nowrap px-2 py-2">
                                <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                  tr.dacIsLossy ? 'border-amber-400/40 bg-amber-400/10 text-amber-300' : (spNotFound.has(tr.id) && tr.matchStatus === 'missing' ? 'border-red-400/50 bg-red-500/15 text-red-300' : badge.cls)
                                }`}>
                                  {tr.dacIsLossy ? 'On DAC (Lossy)' : (spNotFound.has(tr.id) && tr.matchStatus === 'missing' ? 'Not found' : badge.label)}
                                  {tr.dacMatch?.qualityLabel ? ` · ${tr.dacMatch.qualityLabel}` : ''}
                                  {tr.matchConfidence === 'fuzzy' ? ' ~' : ''}
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-muted">{formatDuration(tr.duration)}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-right">
                                {tr.matchStatus === 'missing' ? (
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <button type="button"
                                      disabled={spDownloading}
                                      onClick={() => downloadMissingTracks([tr])}
                                      title="Download via Lokal's configured sources"
                                      className="inline-flex items-center gap-1 rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-40">
                                      {isRowDownloading ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                                      {isRowDownloading ? 'Queuing…' : 'Download'}
                                    </button>
                                    <button type="button"
                                      onClick={() => openInLokalSearch(tr)}
                                      title="Open in Lokal Search to pick source & download"
                                      className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/60 px-2 py-1 text-[11px] text-muted hover:bg-card hover:text-text">
                                      <Search size={11} /> Search
                                    </button>
                                    <button type="button"
                                      onClick={() => openBuyLinks(tr)}
                                      title="Find in Lossless Stores"
                                      className="rounded-lg border border-border/50 bg-elevated/40 p-1.5 text-muted hover:bg-card hover:text-text">
                                      <ExternalLink size={11} />
                                    </button>
                                  </div>
                                ) : tr.matchStatus === 'in_local' && tr.localMatch?.file_path ? (
                                  <button type="button"
                                    onClick={() => openSmartPlacement([{ ...tr.localMatch, genre: tr.localMatch.genre || '' }], { playlistName: spActivePlaylist?.name || 'Spotify Sync' })}
                                    title="Copy this downloaded song onto your DAP"
                                    className="inline-flex items-center gap-1 rounded-lg bg-accent/15 border border-accent/40 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/25">
                                    <Upload size={11} /> Sync to DAP
                                  </button>
                                ) : tr.matchStatus === 'on_dac' && tr.dacMatch?.relativePath ? (
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    {tr.dacIsLossy && (
                                      <button type="button"
                                        onClick={() => openInLokalSearch(tr)}
                                        title="Find a higher-quality version in Lokal Search"
                                        className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-elevated/50 px-2 py-1 text-[11px] text-muted hover:bg-card hover:text-text">
                                        <Search size={11} /> Search
                                      </button>
                                    )}
                                    <button type="button"
                                      onClick={() => deletePaths([tr.dacMatch.relativePath], { label: tr.title })}
                                      title={`Remove ${tr.dacMatch.relativePath} from DAC`}
                                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] text-red-300 hover:bg-red-500/20">
                                      <Trash2 size={11} /> Remove
                                    </button>
                                  </div>
                                ) : null}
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
                      <div className="flex items-center gap-1.5">
                        <button type="button" disabled={spPage <= 0} onClick={() => setSpPage(p => Math.max(0, p - 1))}
                          className="rounded-lg border border-border/60 bg-elevated/50 px-3 py-1 hover:text-text disabled:opacity-40">Prev</button>
                        <span className="px-2 py-1 tabular-nums">{spPage + 1} / {spTotalPages}</span>
                        <button type="button" disabled={spPage >= spTotalPages - 1} onClick={() => setSpPage(p => Math.min(spTotalPages - 1, p + 1))}
                          className="rounded-lg border border-border/60 bg-elevated/50 px-3 py-1 hover:text-text disabled:opacity-40">Next</button>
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
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 space-y-3.5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Edit DAC Track Tags</h2>
              <button type="button" onClick={() => setEditingTrack(null)} className="rounded-lg p-1 text-muted hover:text-text"><X size={15} /></button>
            </div>
            <p className="truncate font-mono text-[11px] text-muted">{editingTrack.relativePath}</p>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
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
                    className="w-full rounded-lg border border-border/70 bg-base px-3 py-1.5 text-xs text-text outline-none focus:border-accent" />
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditingTrack(null)} className="rounded-lg border border-border/70 px-3.5 py-1.5 text-xs text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={saveTags} className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950">Write Tags</button>
            </div>
          </div>
        </div>
      )}

      {/* RENAME / MOVE MODAL */}
      {renameModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 space-y-3.5 shadow-2xl">
            <h2 className="text-sm font-semibold text-white">Rename / Move on DAC</h2>
            <p className="font-mono text-[11px] text-muted">From: {renameModal.from}</p>
            <input value={renameModal.to} onChange={e => setRenameModal(prev => ({ ...prev, to: e.target.value }))}
              className="w-full rounded-lg border border-border/70 bg-base px-3 py-2 font-mono text-xs text-text outline-none focus:border-accent" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenameModal(null)} className="rounded-lg border border-border/70 px-3.5 py-1.5 text-xs text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={confirmRename} className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950">Apply</button>
            </div>
          </div>
        </div>
      )}

      {/* EXPORT DAC PLAYLIST MODAL */}
      {playlistModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 space-y-3.5 text-xs shadow-2xl">
            <h2 className="text-sm font-semibold text-white">Export DAC Playlist ({playlistModal.tracks.length} tracks)</h2>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">Playlist Name</span>
              <input value={playlistModal.name} onChange={e => setPlaylistModal(p => ({ ...p, name: e.target.value }))}
                className="w-full rounded-lg border border-border/70 bg-base px-3 py-1.5 text-text outline-none focus:border-accent" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-muted">Playlist Folder on DAC</span>
              <input value={playlistModal.playlistDir} onChange={e => setPlaylistModal(p => ({ ...p, playlistDir: e.target.value }))}
                className="w-full rounded-lg border border-border/70 bg-base px-3 py-1.5 font-mono text-text outline-none focus:border-accent" />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label>
                <span className="mb-1 block text-[11px] text-muted">Format</span>
                <select value={playlistModal.format} onChange={e => setPlaylistModal(p => ({ ...p, format: e.target.value }))}
                  className="w-full rounded-lg border border-border/70 bg-base px-2.5 py-1.5 text-text">
                  <option value="m3u8">M3U8 (UTF-8)</option>
                  <option value="m3u">M3U</option>
                </select>
              </label>
              <label>
                <span className="mb-1 block text-[11px] text-muted">Path Separator</span>
                <select value={playlistModal.separator} onChange={e => setPlaylistModal(p => ({ ...p, separator: e.target.value }))}
                  className="w-full rounded-lg border border-border/70 bg-base px-2.5 py-1.5 text-text">
                  <option value="/">Forward slash (/)</option>
                  <option value="\\">Backslash (\)</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setPlaylistModal(null)} className="rounded-lg border border-border/70 px-3.5 py-1.5 text-muted hover:text-text">Cancel</button>
              <button type="button" onClick={submitExportPlaylist} className="rounded-lg bg-accent px-3.5 py-1.5 font-semibold text-slate-950">Save Playlist</button>
            </div>
          </div>
        </div>
      )}

      {/* SYNC LOCAL TO DAC DRY-RUN MODAL */}
      {syncPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-xl rounded-2xl border border-border bg-surface p-5 space-y-3.5 text-xs shadow-2xl">
            <h2 className="text-sm font-semibold text-white">Dry-Run: Sync Local Library Files to DAC</h2>
            <p className="text-muted">
              Ready to copy <strong className="text-text">{syncPlan.operations.length}</strong> local file(s) ({formatBytes(syncPlan.bytesNeeded)})
              {syncPlan.freeBytes > 0 && ` · DAC free space: ${formatBytes(syncPlan.freeBytes)}`}
              {syncPlan.skipped?.length ? ` · Skipped: ${syncPlan.skipped.length}` : ''}
            </p>
            {!syncPlan.fitsOnDevice && (
              <p className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-red-300">Warning: Estimated copy size exceeds available DAC free space.</p>
            )}
            <div className="max-h-60 overflow-y-auto rounded-xl border border-border/60 bg-base p-2.5 font-mono text-[11px] space-y-1">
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
                <button type="button" disabled={syncBusy} onClick={() => setSyncPlan(null)} className="rounded-lg border border-border/70 px-3.5 py-1.5 text-muted hover:text-text">Cancel</button>
                <button type="button" disabled={syncBusy || !syncPlan.operations.length} onClick={executeSyncToDac}
                  className="rounded-lg bg-accent px-3.5 py-1.5 font-semibold text-slate-950 disabled:opacity-40">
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
          <div className="w-full max-w-2xl rounded-2xl border border-border bg-surface p-5 space-y-3.5 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Smart Add to DAC ({smartPlan.items.filter(i => !i.skip).length} tracks)</h2>
                <p className="text-[11px] text-muted">
                  Choose Author folders (with fuzzy match + auto-genre), Playlist, or Both · {formatBytes(smartPlan.bytesNeeded)}
                  {smartPlan.freeBytes > 0 ? ` (${formatBytes(smartPlan.freeBytes)} free)` : ''}
                </p>
              </div>
              <button type="button" onClick={clearSmartQueue} disabled={smartBusy} aria-label="Close sync queue" className="rounded-lg p-1 text-muted hover:text-text"><X size={15} /></button>
            </div>

            {/* Placement mode controls */}
            <div className="flex flex-wrap items-center gap-2 border-y border-border/60 py-2.5">
              {[
                ['author', 'Author Folders'],
                ['playlist', 'Playlist Only'],
                ['both', 'Author Folders + Playlist'],
              ].map(([m, lbl]) => (
                <button key={m} type="button"
                  onClick={() => { setSmartMode(m); void recomputeSmartPlan(smartSourceTracks, { placementMode: m }) }}
                  className={`rounded-full border px-3 py-1 text-[11px] font-medium ${smartMode === m ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border/60 bg-elevated/50 text-muted hover:text-text'}`}>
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
                  className="flex-1 rounded-lg border border-border/70 bg-base px-3 py-1.5 text-text outline-none focus:border-accent" />
              </div>
            )}

            {/* T3Code AI Autofill Bar inside Smart Add */}
            {smartMode !== 'playlist' && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-elevated/40 px-3 py-2">
                <Sparkles size={13} className="text-accent shrink-0" />
                <span className="text-[11px] font-medium text-text">T3Code AI:</span>
                <T3ModelPicker providers={t3Providers} value={t3ModelKey} loading={t3LoadingModels} compact
                  onChange={key => { setT3ModelKey(key); try { localStorage.setItem(T3_MODEL_STORAGE_KEY, key) } catch {} }} />
                <button type="button" onClick={refreshT3Models} disabled={t3LoadingModels} title="Refresh T3Code models"
                  className="rounded-md border border-border/60 bg-surface p-1 text-muted hover:text-text disabled:opacity-40">
                  <RefreshCw size={11} className={t3LoadingModels ? 'animate-spin' : ''} />
                </button>
                <button type="button" disabled={t3Busy || !t3ModelKey} onClick={autofillSmartPlacementWithT3}
                  className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent/15 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-40">
                  {t3Busy ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                  {t3Busy ? 'Autofilling…' : 'Autofill Folders'}
                </button>
                {t3Error && <span className="w-full text-[10px] text-amber-300">{t3Error}</span>}
              </div>
            )}

            <fieldset disabled={smartBusy || smartPlanning} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-border/60 py-2 text-[11px]">
              <legend className="sr-only">Sync queue options</legend>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" className="selection-checkbox" checked={smartIncludeUpgrades}
                  onChange={event => toggleSyncUpgrades(event.target.checked)} />
                Include quality upgrades
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" className="selection-checkbox" checked={smartHideSkipped}
                  onChange={event => setSmartHideSkipped(event.target.checked)} />
                Hide skipped tracks ({smartPlan.items.filter(item => item.skip).length})
              </label>
              <button type="button" className="text-accent disabled:opacity-40" onClick={removeSkippedFromQueue}
                disabled={!smartPlan.items.some(item => item.skip)}>Remove skipped from queue</button>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" className="selection-checkbox" checked={smartRemoveReplaced}
                  onChange={event => setSmartRemoveReplaced(event.target.checked)} />
                Delete lower-quality copies on this DAP drive after copying
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" className="selection-checkbox" checked={smartTrashLocal}
                  onChange={event => setSmartTrashLocal(event.target.checked)} />
                Move lower-quality computer copies to Trash after copying
              </label>
            </fieldset>

            {smartPlan.needsUserChoiceCount > 0 && (
              <p className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-amber-200">
                {smartPlan.needsUserChoiceCount} track(s) matched multiple existing folders or authors — pick an existing folder below or edit the path before copying.
              </p>
            )}

            <div className="max-h-80 overflow-y-auto divide-y divide-border/40 rounded-xl border border-border/60 bg-base">
              {smartHideSkipped && smartPlan.items.every(item => item.skip) && <p className="p-3 text-muted">No tracks are selected. Show skipped tracks to review the queue.</p>}
              {smartPlan.items.filter(item => !smartHideSkipped || !item.skip).map(item => {
                const draftPath = smartDraftPaths[item.itemKey] !== undefined ? smartDraftPaths[item.itemKey] : item.chosenAuthorPath
                const existingList = smartPlan.existingFolders || []
                const primaryAuthor = item.authors?.[0] || item.artist || ''
                const exactExistingSelected = existingList.includes(draftPath)
                return (
                  <div key={item.itemKey} className={`p-3 space-y-2 ${item.skip ? 'opacity-45' : ''}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <input
                          type="checkbox"
                          className="selection-checkbox mt-0.5 h-3.5 w-3.5 shrink-0"
                          checked={!item.skip}
                          disabled={smartBusy || smartPlanning}
                          onChange={e => toggleSmartSkip(item.itemKey, !e.target.checked)}
                          title={item.skip ? 'Include track' : 'Skip track'}
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-text">{item.title} <span className="font-normal text-muted">— {item.artist}</span></div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                            <span className={`rounded-full border px-1.5 py-px font-sans text-[9px] font-medium ${
                              item.willCreateFolder
                                ? 'border-amber-400/40 bg-amber-400/10 text-amber-300'
                                : 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300'
                            }`}>
                              {item.willCreateFolder ? 'New folder' : 'Existing folder'}
                            </span>
                            {item.alreadyOnDac && (
                              <span className="rounded-full border border-sky-400/40 bg-sky-400/10 px-1.5 py-px font-sans text-[9px] font-medium text-sky-300"
                                title={item.existingDacPath || ''}>
                                Already on DAC{item.betterQualityLocal ? ' (local is higher quality)' : ''}
                              </span>
                            )}
                            <span className="truncate text-muted">{item.targetRel}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {item.reasons.length > 0 && (
                      <div className="text-[11px] text-amber-300">{item.reasons.join(' · ')}</div>
                    )}

                    {smartMode !== 'playlist' && !item.skip && (
                      <div className="space-y-1.5 pl-5">
                        {/* Suggested / Similar Existing Folders (Author & Genre) */}
                        {(item.genreCandidates?.length > 0 || item.authorCandidates?.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] text-muted">Similar folders:</span>
                            {(item.genreCandidates || []).map(c => (
                              <React.Fragment key={`g:${c.relativePath}`}>
                                <button type="button"
                                  title={`Put directly in existing folder ${c.relativePath} (no new folder)`}
                                  onClick={() => setSmartFolderImmediate(item.itemKey, c.relativePath)}
                                  className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                                    draftPath === c.relativePath
                                      ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-300'
                                      : 'border-border/60 bg-elevated text-text hover:border-accent/50'
                                  }`}>
                                  {c.relativePath}
                                </button>
                                {primaryAuthor && (
                                  <button type="button"
                                    title={`Create/use ${c.relativePath}/${primaryAuthor}`}
                                    onClick={() => setSmartFolderImmediate(item.itemKey, `${c.relativePath}/${primaryAuthor}`)}
                                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                                      draftPath === `${c.relativePath}/${primaryAuthor}`
                                        ? 'border-accent/60 bg-accent/15 text-accent'
                                        : 'border-border/50 bg-surface text-muted hover:text-text'
                                    }`}>
                                    + {c.name}/{primaryAuthor}
                                  </button>
                                )}
                              </React.Fragment>
                            ))}
                            {(item.authorCandidates || []).map(c => (
                              <button key={`a:${c.relativePath}`} type="button"
                                title={`Use existing folder ${c.relativePath}`}
                                onClick={() => setSmartFolderImmediate(item.itemKey, c.relativePath)}
                                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors ${
                                  draftPath === c.relativePath
                                    ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-300'
                                    : 'border-border/60 bg-elevated text-text hover:border-accent/50'
                                }`}>
                                {c.relativePath}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Pick ANY existing folder OR type custom path (full keyboard support: arrows + spaces) */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={exactExistingSelected ? draftPath : '__custom__'}
                            onChange={e => {
                              if (e.target.value !== '__custom__') setSmartFolderImmediate(item.itemKey, e.target.value)
                            }}
                            className="max-w-[240px] rounded-md border border-border/60 bg-elevated px-2 py-1 text-[11px] text-text outline-none focus:border-accent"
                            title="Choose an existing folder on the DAC"
                          >
                            <option value="__custom__">Custom / new path…</option>
                            <option value="">(DAC Root)</option>
                            {existingList.map(folder => (
                              <option key={folder} value={folder}>{folder}</option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={draftPath}
                            onKeyDown={e => e.stopPropagation()}
                            onChange={e => setSmartFolderTyping(item.itemKey, e.target.value)}
                            onBlur={() => {
                              clearTimeout(smartRecomputeTimerRef.current)
                              const next = { ...smartOverrides, [item.itemKey]: { ...(smartOverrides[item.itemKey] || {}), authorFolder: draftPath } }
                              void recomputeSmartPlan(smartSourceTracks, { overrides: next })
                            }}
                            className="min-w-[160px] flex-1 rounded-md border border-border/60 bg-surface px-2.5 py-1 font-mono text-[11px] text-text outline-none focus:border-accent"
                            placeholder="Folder path on DAC…"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-muted">{syncProgress ? `Copying ${syncProgress.done}/${syncProgress.total}…` : ''}</span>
              <div className="flex gap-2">
                <button type="button" disabled={smartBusy} onClick={clearSmartQueue}
                  className="rounded-lg border border-border/70 px-3.5 py-1.5 text-muted hover:text-text">Clear queue</button>
                <button type="button" disabled={smartBusy || smartPlanning || !smartPlan.fitsOnDevice || !smartPlan.items.some(i => !i.skip && i.isLocalFile)} onClick={executeSmartPlacement}
                  className="rounded-lg bg-accent px-3.5 py-1.5 font-semibold text-slate-950 disabled:opacity-40">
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
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 space-y-3.5 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Find in Lossless Stores</h2>
              <button type="button" onClick={() => setBuyLinksTrack(null)} className="rounded-lg p-1 text-muted hover:text-text"><X size={15} /></button>
            </div>
            <p className="text-muted">{buyLinksTrack.title} — {buyLinksTrack.artist}</p>
            <div className="space-y-1.5">
              {buyLinks.map(link => (
                <button key={link.store} type="button"
                  onClick={() => window.electron?.openExternal?.(link.url) || window.open(link.url, '_blank', 'noopener')}
                  className="flex w-full items-center justify-between rounded-xl border border-border/60 bg-elevated/60 px-3.5 py-2.5 text-left hover:bg-card">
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
