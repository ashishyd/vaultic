import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

interface ModalBackdropProps {
  onClose: () => void
  children: ReactNode
  className?: string
}

/**
 * Dimmed backdrop that closes on a genuine click on the backdrop itself — not on
 * a text selection that starts inside the modal (e.g. dragging to place the
 * cursor or select text in an input) and happens to release outside the modal
 * bounds. A plain `onClick={onClose}` on the backdrop fires in that case too,
 * since a browser "click" event targets wherever the mouse was released, not
 * where the drag started — closing the modal out from under the user mid-edit.
 * This only closes when both mousedown and the resulting click landed on the
 * backdrop itself.
 */
export function ModalBackdrop({ onClose, children, className }: ModalBackdropProps): JSX.Element {
  const mouseDownOnBackdrop = useRef(false)

  const root = useRef<HTMLDivElement>(null)

  function focusable(): HTMLElement[] {
    return [...(root.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]') ?? [])].filter(
      (el) => !el.hasAttribute('disabled')
    )
  }

  // Move focus into the dialog, and give it back to whatever opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    // A dialog still waiting for Touch ID has nothing to focus yet, so take focus itself.
    if (!root.current?.contains(opener)) (focusable()[0] ?? root.current)?.focus()
    return () => opener?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== 'Tab') return
    const items = focusable()
    if (items.length === 0) return
    const edge = e.shiftKey ? items[0] : items[items.length - 1]
    if (document.activeElement !== edge) return
    e.preventDefault()
    items[e.shiftKey ? items.length - 1 : 0].focus()
  }

  function handleMouseDown(e: MouseEvent<HTMLDivElement>): void {
    mouseDownOnBackdrop.current = e.target === e.currentTarget
  }

  function handleClick(e: MouseEvent<HTMLDivElement>): void {
    if (e.target === e.currentTarget && mouseDownOnBackdrop.current) onClose()
  }

  return (
    <div
      ref={root}
      role="dialog"
      tabIndex={-1}
      aria-modal="true"
      onKeyDown={handleKeyDown}
      className={className ?? 'fixed inset-0 z-50 flex items-center justify-center bg-black/50'}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
    >
      {children}
    </div>
  )
}
