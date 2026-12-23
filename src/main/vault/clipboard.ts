import { clipboard } from 'electron'

const CLIPBOARD_CLEAR_MS = 30_000

let pending: string | null = null

export async function copyWithAutoClear(value: string): Promise<void> {
  pending = value
  await clipboard.writeText(value)
  setTimeout(() => void clearCopiedSecret(value), CLIPBOARD_CLEAR_MS)
}

export function hasCopiedSecret(): boolean {
  return pending !== null
}

/** Clears the clipboard only if it still holds our secret. Also called on quit, where the timer would be lost. */
export async function clearCopiedSecret(value: string | null = pending): Promise<void> {
  if (value !== null && (await clipboard.readText()) === value) await clipboard.writeText('')
  if (value === pending) pending = null
}
