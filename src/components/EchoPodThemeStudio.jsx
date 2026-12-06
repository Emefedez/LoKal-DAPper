import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { api } from '../api'

const button = 'rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-text hover:bg-card'

export default function EchoPodThemeStudio({ initialPage, onClose }) {
  const surface = useRef(null)
  const [error, setError] = useState('')
  const [page, setPage] = useState(initialPage)

  useEffect(() => {
    const fromGuest = api.onEchoEditorClosed(onClose)
    const onKey = event => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      fromGuest?.()
      void api.echoEditorClose()
    }
  }, [onClose])

  useEffect(() => {
    let alive = true
    let frame = 0
    const sendLayout = async nextPage => {
      const rect = surface.current?.getBoundingClientRect()
      if (!rect || !alive) return
      try {
        const result = await api.echoEditorLayout({
          page: nextPage, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        })
        if (alive && result?.error) setError(result.error)
      } catch (failure) {
        if (alive) setError(failure.message)
      }
    }
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { void sendLayout() })
    })
    const surfaceElement = surface.current
    if (surfaceElement) observer.observe(surfaceElement)
    setError('')
    void sendLayout(page)
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [page])

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="EchoPod themes" className="fixed inset-0 z-[120] flex flex-col bg-base p-3">
      <div className="flex flex-wrap items-center gap-2 pb-3">
        <h2 className="mr-2 text-sm font-semibold text-text">EchoPod themes</h2>
        <button type="button" className={`${button} ml-auto`} onClick={() => setPage(page === 'online' ? initialPage : 'online')}>
          {page === 'online' ? 'Back to bundled themes' : 'Online gallery'}
        </button>
        <button type="button" className={button} onClick={onClose} aria-label="Close EchoPod themes"><X size={15} /></button>
      </div>
      {error && <p role="alert" className="pb-2 text-sm text-red-300">{error}</p>}
      <div ref={surface} className="min-h-0 flex-1" />
    </div>,
    document.body,
  )
}
