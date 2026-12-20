import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

/**
 * Full-screen original-image preview, modelled after DSH's ImageLightbox.
 * Closes on Escape, a backdrop press or the close button; focus returns to the
 * thumbnail that opened it.
 */
export function ImageLightbox({
  src,
  alt = '图片预览',
  onClose,
}: {
  src: string
  alt?: string
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      restoreRef.current?.focus()
    }
  }, [])

  return createPortal(
    <div
      className="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <button
        ref={closeRef}
        type="button"
        className="image-lightbox-close"
        onClick={() => onCloseRef.current()}
        aria-label="关闭图片预览"
        title="关闭图片预览"
      >
        <X size={20} />
      </button>
      <img className="image-lightbox-image" src={src} alt={alt} draggable={false} />
    </div>,
    document.body,
  )
}
