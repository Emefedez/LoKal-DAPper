import React, { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import EchoPodThemeStudio from './EchoPodThemeStudio'

const button = 'rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-text hover:bg-card disabled:opacity-40'
const select = 'min-w-0 rounded-lg border border-border bg-base px-2.5 py-1.5 text-xs text-text'
const models = { '512mb': 'Echo Mini 512 MB', '8gb': 'Echo Mini 8 GB' }

export default function EchoPodPanel({ devices, rootPath, scanning, onEject }) {
  const internalDevices = devices.filter(device => device.storageRole === 'internal')
  const [internalChoice, setInternal] = useState(null)
  const [cardChoice, setCard] = useState(null)
  const [modelChoice, setModel] = useState('')
  const [release, setRelease] = useState(null)
  const [releaseError, setReleaseError] = useState('')
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')
  const [themePage, setThemePage] = useState(null)
  const closeThemes = useCallback(() => setThemePage(null), [])
  const internal = internalChoice ?? (internalDevices.length === 1 ? internalDevices[0].path : '')
  const selected = devices.find(device => device.path === internal)
  const model = modelChoice || (selected?.totalBytes ? (selected.totalBytes < 1024 ** 3 ? '512mb' : '8gb') : '')
  const card = cardChoice ?? (rootPath && rootPath !== internal ? rootPath : '')

  const checkRelease = async () => {
    setChecking(true)
    setReleaseError('')
    try {
      const result = await api.dacEchoPodRelease()
      if (result?.error) { setRelease(null); setReleaseError(result.error) }
      else setRelease(result)
    } catch (failure) { setReleaseError(failure.message) }
    finally { setChecking(false) }
  }
  useEffect(() => { void checkRelease() }, [])

  const run = async (label, action, success) => {
    setBusy(label)
    setMessage('')
    setOutput('')
    setError('')
    try {
      const result = await action()
      if (result?.error) setError(result.error)
      else {
        setMessage(success(result))
        setOutput(result?.output || '')
      }
    } catch (failure) { setError(failure.message) }
    finally { setBusy('') }
  }

  return (
    <section role="tabpanel" aria-label="EchoPod" className="grid gap-3 text-xs md:grid-cols-2">
      <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-text">Firmware update</h2>
        <div className="flex flex-wrap items-center gap-2 text-muted">
          {release && <span>Latest release <a href={release.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">{release.version}</a></span>}
          <button type="button" className={button} disabled={checking || !!busy} onClick={checkRelease}>
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
        {releaseError && <p role="alert" className="text-red-300">{releaseError}</p>}
        <label className="flex flex-wrap items-center gap-2">
          Internal storage
          <select className={select} value={internal} disabled={!!busy} onChange={event => { setInternal(event.target.value); setModel('') }}>
            <option value="">Select a drive</option>
            {devices.map(device => <option key={device.path} value={device.path}>{device.name} · {device.path}</option>)}
          </select>
        </label>
        <label className="flex flex-wrap items-center gap-2">
          Player model
          <select className={select} value={model} disabled={!!busy} onChange={event => setModel(event.target.value)}>
            <option value="">Select your model</option>
            {Object.entries(models).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <p className="text-muted">Charge the player and back up its internal storage before updating.</p>
        <button type="button" className={button} disabled={!!busy || !selected || !release?.models?.includes(model)}
          onClick={() => run('Downloading and verifying firmware…',
            () => api.dacEchoPodUpdate({ target: internal, model, version: release.version }),
            result => result.version + ' staged. Eject both drives, wait for “Update installed”, then unplug and power-cycle the player.')}>
          Download and stage update
        </button>
      </div>
      <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-text">Build EchoPod library</h2>
        <p className="text-muted">Bundled echo-sync builds the library, covers and scan fingerprint on the microSD card.</p>
        <label className="flex flex-wrap items-center gap-2">
          microSD card
          <select className={select} value={card} disabled={!!busy} onChange={event => setCard(event.target.value)}>
            <option value="">Select a drive</option>
            {rootPath && !devices.some(device => device.path === rootPath) && <option value={rootPath}>{rootPath}</option>}
            {devices.filter(device => device.path !== internal).map(device => <option key={device.path} value={device.path}>{device.name} · {device.path}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={!!busy || !card || card === internal}
            onClick={() => run('Building the EchoPod library…', () => api.dacEchoPodIndex({ card, internal }), () => 'EchoPod library updated.')}>
            Build library and covers
          </button>
          <button type="button" className={button} disabled={!!busy || scanning || !card || card === internal}
            onClick={() => run('Ejecting the microSD card…', () => onEject(card), () => 'MicroSD card ejected.')}>
            Eject microSD card
          </button>
          <button type="button" className={button} disabled={!!busy || scanning || !selected}
            onClick={() => run('Ejecting internal storage…', () => onEject(internal), () => 'Internal storage ejected.')}>
            Eject internal storage
          </button>
        </div>
      </div>
      <div className="space-y-3 rounded-xl border border-border bg-surface p-4 md:col-span-2">
        <h2 className="text-sm font-semibold text-text">Themes</h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => setThemePage('editor')}>Open theme editor</button>
          <button type="button" className={button} onClick={() => setThemePage('gallery')}>Browse themes</button>
        </div>
      </div>
      {themePage && <EchoPodThemeStudio initialPage={themePage} onClose={closeThemes} />}
      {(busy || message) && <p role="status" className="text-text md:col-span-2">{busy || message}</p>}
      {error && <p role="alert" className="whitespace-pre-wrap text-red-300 md:col-span-2">{error}</p>}
      {output && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-base p-3 text-muted md:col-span-2">{output}</pre>}
    </section>
  )
}
