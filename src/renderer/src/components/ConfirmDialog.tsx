import { useEscapeKey } from '../lib/use-escape-key'
import { ModalBackdrop } from './ModalBackdrop'

interface ConfirmDialogProps {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'neutral'
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  onCancel
}: ConfirmDialogProps): JSX.Element {
  useEscapeKey(onCancel, true, true)

  return (
    <ModalBackdrop onClose={onCancel}>
      <div
        className="w-full max-w-sm rounded-2xl border border-vt-border bg-vt-surface p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-2 text-sm font-semibold">{title}</h2>
        <p className="mb-5 text-xs text-vt-muted">{message}</p>
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="rounded-lg border border-vt-border px-3 py-1.5 text-sm text-vt-muted hover:bg-vt-surface2"
          >
            {cancelLabel}
          </button>
          <button
            onClick={onConfirm}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium text-vt-bg hover:brightness-110 ${
              tone === 'danger' ? 'bg-vt-danger' : 'bg-vt-teal'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  )
}
