import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, Copy, Disc3, FolderOpen, HardDrive, Link2, Palette, RefreshCw, Sparkles, Zap } from 'lucide-react'
import { api } from '../api'
import { THEMES, applyTheme } from '../theme'
import { useLiteMode, setLiteMode } from '../liteMode'
import ProviderConnections from './ProviderConnections'
import { useTranslation } from '../i18n'

const SETUP_THEMES = ['dark', 'midnight', 'oled', 'warm', 'light', 'neonLime']

const STEPS = [
  { id: 'welcome', title: 'Welcome to LoKal-DAPper', icon: Palette },
  { id: 'storage', title: 'Local Library & DAC Storage', icon: HardDrive },
  { id: 'accounts', title: 'Connect Your Music Accounts', icon: Link2 },
  { id: 'ready', title: 'Ready to Go', icon: Sparkles },
]

export default function Onboarding({ isOpen, onComplete }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const liteMode = useLiteMode()

  const [stepIndex, setStepIndex] = useState(0)
  const [themeKey, setThemeKey] = useState('dark')
  const [musicFolder, setMusicFolder] = useState('')
  const [dacFolder, setDacFolder] = useState('')
  const [devices, setDevices] = useState([])
  const [scanning, setScanning] = useState(false)
  const [scanDone, setScanDone] = useState(false)

  // Spotify OAuth PKCE state right inside Connect Your Music Accounts
  const [spStatus, setSpStatus] = useState({ connected: false, clientId: '', port: 8989, redirectUri: 'http://127.0.0.1:8989/login', profile: null })
  const [spClientId, setSpClientId] = useState('')
  const [spConnecting, setSpConnecting] = useState(false)
  const [spError, setSpError] = useState('')
  const [copiedUri, setCopiedUri] = useState(false)
  const [showMoreAccounts, setShowMoreAccounts] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    let active = true
    ;(async () => {
      try {
        const [settings, dacCfg, devRes, sp] = await Promise.all([
          api.getSettings().catch(() => ({})),
          api.dacGetConfig().catch(() => ({})),
          api.dacDetectDevices().catch(() => ({ devices: [] })),
          api.spotifyOauthStatus().catch(() => null),
        ])
        if (!active) return
        if (settings?.theme && THEMES[settings.theme]) setThemeKey(settings.theme)
        if (settings?.music_folder) setMusicFolder(settings.music_folder)
        if (dacCfg?.rootPath) setDacFolder(dacCfg.rootPath)
        if (Array.isArray(devRes?.devices)) setDevices(devRes.devices)
        if (sp) {
          setSpStatus(sp)
          setSpClientId(sp.clientId || '')
        }
      } catch {}
    })()
    return () => { active = false }
  }, [isOpen])

  if (!isOpen) return null

  const step = STEPS[stepIndex] || STEPS[0]
  const StepIcon = step.icon

  const pickTheme = async (key) => {
    setThemeKey(key)
    const theme = THEMES[key]
    if (theme) {
      applyTheme(theme.vars, key)
      try { await api.saveTheme(key, {}) } catch {}
      try { await api.saveSettings({ theme: key }) } catch {}
    }
  }

  const pickMusicFolder = async () => {
    const folder = await api.openFolder()
    if (!folder) return
    setMusicFolder(folder)
    await api.saveSettings({ music_folder: folder })
  }

  const pickDacFolder = async (explicitPath) => {
    const folder = explicitPath || await api.openFolder()
    if (!folder) return
    setDacFolder(folder)
    await api.dacSetConfig({ rootPath: folder })
  }

  const refreshDrives = async () => {
    const res = await api.dacDetectDevices()
    if (Array.isArray(res?.devices)) setDevices(res.devices)
  }

  const connectSpotify = async () => {
    if (!spClientId.trim()) { setSpError('Enter your Spotify Developer Client ID first.'); return }
    setSpError('')
    setSpConnecting(true)
    const res = await api.spotifyOauthConnect({ clientId: spClientId.trim(), port: spStatus.port || 8989 })
    setSpConnecting(false)
    if (res?.error) { setSpError(res.error); return }
    setSpStatus(res)
  }

  const finishSetup = async (openDac = true) => {
    try {
      await api.saveSettings({ theme: themeKey, auto_update: '0' })
      if (musicFolder && !scanDone) {
        setScanning(true)
        await api.scanFolder(musicFolder).catch(() => {})
        setScanDone(true)
        setScanning(false)
      }
    } catch {}
    localStorage.setItem('lokal-onboarding-complete', 'true')
    localStorage.setItem('lokal-post-onboarding-tour-shown', '1')
    onComplete()
    if (openDac) navigate('/dac')
  }

  const skipSetup = () => {
    localStorage.setItem('lokal-onboarding-complete', 'true')
    localStorage.setItem('lokal-post-onboarding-tour-shown', '1')
    onComplete()
  }

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-xl rounded-2xl border border-border bg-surface text-text shadow-2xl overflow-hidden">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <StepIcon size={16} />
            </div>
            <div>
              <p className="text-[11px] font-display uppercase tracking-wider text-muted">
                LoKal-DAPper Setup · Step {stepIndex + 1} of {STEPS.length}
              </p>
              <h2 className="text-sm font-semibold text-text">{t(step.title)}</h2>
            </div>
          </div>
          <button type="button" onClick={skipSetup} className="text-xs text-muted hover:text-text">
            {t('Skip')}
          </button>
        </div>

        {/* Step content */}
        <div className="p-5 space-y-4 max-h-[65vh] overflow-y-auto">
          {step.id === 'welcome' && (
            <div className="space-y-4">
              <p className="text-xs leading-relaxed text-muted">
                <strong className="text-text">LoKal-DAPper</strong> is a lightweight, DAC/DAP-focused fork of Lokal Music. Organize your portable player&apos;s storage, inspect lossless metadata, and cross-match your Spotify library — without heavy visual overhead or unsolicited upstream auto-updates.
              </p>

              <div className="rounded-xl border border-border bg-elevated p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Zap size={16} className="text-accent shrink-0" />
                  <div>
                    <p className="text-xs font-medium text-text">Lite UI Mode (Spotifast-inspired)</p>
                    <p className="text-[11px] text-muted">Flat surfaces, zero blur/animations, lower CPU &amp; GPU load. Toggle anytime in the sidebar.</p>
                  </div>
                </div>
                <button type="button" onClick={() => setLiteMode(!liteMode)}
                  className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium ${liteMode ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-card text-muted hover:text-text'}`}>
                  {liteMode ? 'On' : 'Off'}
                </button>
              </div>

              <div>
                <p className="mb-2 text-xs font-medium text-text">Choose Theme</p>
                <div className="grid grid-cols-3 gap-2">
                  {SETUP_THEMES.map(key => {
                    const theme = THEMES[key]
                    if (!theme) return null
                    const active = themeKey === key
                    return (
                      <button key={key} type="button" onClick={() => pickTheme(key)}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs ${active ? 'border-accent bg-accent/10 text-text' : 'border-border bg-elevated text-muted hover:text-text'}`}>
                        <span className="flex h-4 w-4 shrink-0 overflow-hidden rounded-full border border-white/20">
                          <span className="w-1/2 h-full" style={{ background: theme.vars['--bg'] }} />
                          <span className="w-1/2 h-full" style={{ background: theme.vars['--accent'] }} />
                        </span>
                        <span className="truncate">{theme.name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}

          {step.id === 'storage' && (
            <div className="space-y-4">
              {/* DAC / DAP Storage Folder */}
              <div className="rounded-xl border border-border bg-elevated p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-text">1. Portable DAC / DAP Storage</p>
                    <p className="text-[11px] text-muted">Pick your mounted DAC/DAP drive or SD card folder to inspect, organize, tag, and sync.</p>
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    <button type="button" onClick={refreshDrives} title="Detect drives"
                      className="rounded-lg border border-border bg-card p-1.5 text-muted hover:text-text">
                      <RefreshCw size={13} />
                    </button>
                    <button type="button" onClick={() => pickDacFolder()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-slate-950">
                      <HardDrive size={13} /> Browse DAC
                    </button>
                  </div>
                </div>
                {dacFolder && <p className="truncate rounded bg-base px-2.5 py-1.5 font-mono text-[11px] text-accent">{dacFolder}</p>}
                {devices.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {devices.map(dev => (
                      <button key={dev.path} type="button" onClick={() => pickDacFolder(dev.path)}
                        className={`rounded border px-2 py-1 text-[11px] ${dacFolder === dev.path ? 'border-accent bg-accent/15 text-accent' : 'border-border bg-card text-muted hover:text-text'}`}>
                        {dev.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Local Music Library Folder */}
              <div className="rounded-xl border border-border bg-elevated p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-text">2. Computer Music Folder (Optional)</p>
                    <p className="text-[11px] text-muted">Your local lossless archive used for playback and matching/syncing tracks onto your DAC.</p>
                  </div>
                  <button type="button" onClick={pickMusicFolder}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-text hover:bg-base">
                    <FolderOpen size={13} /> Choose Folder
                  </button>
                </div>
                {musicFolder && <p className="truncate rounded bg-base px-2.5 py-1.5 font-mono text-[11px] text-text">{musicFolder}</p>}
              </div>
            </div>
          )}

          {step.id === 'accounts' && (
            <div className="space-y-4">
              {/* Primary: Official Spotify OAuth PKCE */}
              <div className="rounded-xl border border-border bg-elevated p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-text">Spotify (Official Web API · OAuth 2.0 + PKCE)</p>
                    <p className="text-[11px] text-muted">Read-only access to Liked Songs, playlists, and albums to match against your local library &amp; DAC.</p>
                  </div>
                  {spStatus.connected && (
                    <span className="shrink-0 rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] text-emerald-300">
                      Connected{spStatus.profile?.displayName ? `: ${spStatus.profile.displayName}` : ''}
                    </span>
                  )}
                </div>

                {!spStatus.connected && (
                  <div className="space-y-2">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-muted">Spotify Developer Client ID</label>
                        <input value={spClientId} onChange={e => setSpClientId(e.target.value)}
                          placeholder="Paste Client ID from Spotify Dashboard"
                          className="w-full rounded-lg border border-border bg-base px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent" />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-muted">Redirect URI to add in Spotify</label>
                        <div className="flex gap-1">
                          <input readOnly value={spStatus.redirectUri || 'http://127.0.0.1:8989/login'}
                            className="w-full rounded-lg border border-border bg-card px-2 py-1.5 font-mono text-[11px] text-muted" />
                          <button type="button"
                            onClick={() => { navigator.clipboard?.writeText(spStatus.redirectUri || 'http://127.0.0.1:8989/login'); setCopiedUri(true); setTimeout(() => setCopiedUri(false), 1500) }}
                            className="rounded-lg border border-border bg-card px-2 text-muted hover:text-text">
                            {copiedUri ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                          </button>
                        </div>
                      </div>
                    </div>
                    {spError && <p className="text-xs text-red-400">{spError}</p>}
                    <div className="flex items-center gap-2">
                      <button type="button" disabled={spConnecting || !spClientId.trim()} onClick={connectSpotify}
                        className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">
                        {spConnecting ? 'Waiting for browser sign-in…' : 'Sign In with Spotify'}
                      </button>
                      {spConnecting && (
                        <button type="button" onClick={() => { api.spotifyOauthCancelConnect(); setSpConnecting(false) }}
                          className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted hover:text-text">Cancel</button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Optional legacy Lokal accounts (Last.fm / YouTube Music) */}
              <div className="rounded-xl border border-border bg-elevated/60 p-3">
                <button type="button" onClick={() => setShowMoreAccounts(v => !v)}
                  className="flex w-full items-center justify-between text-xs text-muted hover:text-text">
                  <span>Other optional accounts (Last.fm, YouTube Music)</span>
                  <span>{showMoreAccounts ? 'Hide' : 'Show'}</span>
                </button>
                {showMoreAccounts && (
                  <div className="mt-3">
                    <ProviderConnections compact />
                  </div>
                )}
              </div>
            </div>
          )}

          {step.id === 'ready' && (
            <div className="space-y-3 text-xs">
              <p className="text-muted">Everything is configured for your DAC &amp; local library workflow:</p>
              <div className="rounded-xl border border-border bg-elevated p-3.5 space-y-1.5">
                <div className="flex justify-between gap-2"><span className="text-muted">Theme &amp; UI</span><span className="text-text">{THEMES[themeKey]?.name || themeKey} · Lite UI {liteMode ? 'On' : 'Off'}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted">DAC Folder</span><span className="truncate font-mono text-text">{dacFolder || 'Not set yet'}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted">Local Library</span><span className="truncate font-mono text-text">{musicFolder || 'Not set yet'}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted">Spotify OAuth</span><span className="text-text">{spStatus.connected ? `Connected (${spStatus.profile?.displayName || 'OK'})` : 'Not connected'}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted">Upstream Auto-Updates</span><span className="text-emerald-300">Disabled (tracks Emefedez/LoKal-DAPper)</span></div>
              </div>
            </div>
          )}
        </div>

        {/* Footer controls */}
        <div className="flex items-center justify-between border-t border-border bg-elevated/40 px-5 py-3">
          <button type="button" disabled={stepIndex === 0} onClick={() => setStepIndex(i => Math.max(0, i - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:text-text disabled:opacity-30">
            <ChevronLeft size={14} /> Back
          </button>

          <div className="flex items-center gap-1.5">
            {STEPS.map((s, idx) => (
              <span key={s.id} className={`h-1.5 rounded-full ${idx === stepIndex ? 'w-5 bg-accent' : 'w-1.5 bg-border2'}`} />
            ))}
          </div>

          {stepIndex < STEPS.length - 1 ? (
            <button type="button" onClick={() => setStepIndex(i => Math.min(STEPS.length - 1, i + 1))}
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950">
              Next <ChevronRight size={14} />
            </button>
          ) : (
            <div className="flex gap-2">
              <button type="button" disabled={scanning} onClick={() => finishSetup(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:text-text disabled:opacity-40">
                Open Home
              </button>
              <button type="button" disabled={scanning} onClick={() => finishSetup(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50">
                {scanning ? <><Disc3 size={14} className="animate-spin" /> Scanning…</> : <><Check size={14} /> Open DAC &amp; Sync</>}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function useOnboarding() {
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const checkOnboarding = async () => {
      const completed = localStorage.getItem('lokal-onboarding-complete')
      if (!completed) {
        try {
          const settings = await api.getSettings()
          if (!settings?.music_folder && !settings?.dac_root_path) {
            setShowOnboarding(true)
          }
        } catch {
          setShowOnboarding(true)
        }
      }
      setLoading(false)
    }
    checkOnboarding()
  }, [])

  return {
    showOnboarding,
    completeOnboarding: () => setShowOnboarding(false),
    loading,
  }
}
