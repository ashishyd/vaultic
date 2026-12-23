import { app, type BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import { vaultStore } from './vault-store'
import { biometricGate } from './biometric'

const MASTER_PASSWORD_PROMPT_TIMEOUT_MS = 5 * 60 * 1000

type PendingMasterPassword = {
  resolve: (ok: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

const pendingMasterPassword = new Map<string, PendingMasterPassword>()

let openWindow: (() => Promise<BrowserWindow>) | null = null

/** index.ts registers how to get the main window, opening it if the app is sitting in the tray. */
export function setPromptWindowOpener(opener: () => Promise<BrowserWindow>): void {
  openWindow = opener
}

function finishMasterPasswordRequest(requestId: string, ok: boolean): void {
  const pending = pendingMasterPassword.get(requestId)
  if (!pending) return
  clearTimeout(pending.timer)
  pendingMasterPassword.delete(requestId)
  pending.resolve(ok)
}

/** Ask a renderer window for the master password, verified against the unlocked vault key. */
async function promptMasterPassword(reason: string): Promise<boolean> {
  const win = await openWindow?.()
  if (!win || win.isDestroyed()) return false
  if (!win.isFocused()) {
    win.show()
    app.focus({ steal: true })
  }

  const requestId = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      finishMasterPasswordRequest(requestId, false)
    }, MASTER_PASSWORD_PROMPT_TIMEOUT_MS)

    pendingMasterPassword.set(requestId, { resolve, timer })
    win.webContents.send('vault:needMasterPassword', { requestId, reason })
  })
}

/** Completes a re-prompt. A wrong password keeps it open; null cancels it. */
export async function confirmMasterPassword(
  requestId: string,
  password: string | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!pendingMasterPassword.has(requestId)) return { ok: false as const, error: 'This confirmation request expired.' }

  if (password === null) {
    finishMasterPasswordRequest(requestId, false)
    return { ok: true as const }
  }

  const valid = await vaultStore.verifyMasterPassword(password)
  if (!valid) return { ok: false as const, error: 'Wrong master password.' }

  finishMasterPasswordRequest(requestId, true)
  return { ok: true as const }
}

/** Touch ID when available; otherwise re-prompt for the master password. Never allow-through. */
export function requireAuth(reason: string): Promise<boolean> {
  return biometricGate(reason, () => promptMasterPassword(reason))
}
