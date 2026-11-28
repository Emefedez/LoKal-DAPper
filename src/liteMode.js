import { useSyncExternalStore } from 'react'

// Spotifast-inspired Lite UI Mode: eliminates heavy blur/glass filters,
// framer-motion page transitions, animated wallpapers, and extra decorative
// panels while keeping every Lokal feature accessible with a 1-click toggle.
const STORAGE_KEY = 'lokal-lite-mode'
const listeners = new Set()

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
    if (raw === '1' || raw === 'true') return true
  } catch {}
  return true
}

let enabled = typeof window !== 'undefined' ? readStored() : true

export function getLiteMode() {
  return enabled
}

export function setLiteMode(next) {
  const value = Boolean(next)
  if (value === enabled) return
  enabled = value
  try { localStorage.setItem(STORAGE_KEY, value ? '1' : '0') } catch {}
  for (const listener of listeners) listener()
}

export function toggleLiteMode() {
  setLiteMode(!enabled)
}

export function useLiteMode() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => enabled,
    () => true,
  )
}
