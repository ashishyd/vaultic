import { app } from 'electron'
import { mkdir, readdir, readFile, writeFile, unlink, open, rename, copyFile, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { randomUUID, timingSafeEqual } from 'crypto'
import {
  decryptVault,
  decryptWithKey,
  encryptVault,
  encryptVaultWithKey,
  generateSalt,
  deriveKey,
  type EncryptedVault
} from './crypto'
import { decryptQueuedItem, generateQueueKey } from './save-queue'
import type { QueuedBookmark, QueuedLogin, QueuedSave, QueueKey } from './save-queue'
import { generateTotpCode, normalizeTotpSecret } from './totp'
import { hostnameOf } from './url-match'
import type { LinkCheckStatus } from './link-preview'

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000 // permanently purge soft-deletes after 30 days
const TRASH_RETENTION_MS_INTERNAL = TRASH_RETENTION_MS

interface ApiKeyRecord {
  id: string
  project: string
  name: string
  value: string
  notes?: string
  /** Basename of the .env file this key was imported from (e.g. ".env", ".env.local"). Unset for manually-added keys. */
  envFile?: string
  createdAt: number
  updatedAt: number
  deletedAt?: number
  /** Set whenever the value is revealed, copied or injected by `vaultic run`. Old vaults lack it. */
  lastUsedAt?: number
  /** User-set expiry (ms epoch). */
  expiresAt?: number
}

export interface PasswordHistoryEntry {
  password: string
  replacedAt: number
}

const PASSWORD_HISTORY_LIMIT = 5
const BACKUPS_KEPT = 7

/** Call before changing a login: remembers the old password and keeps the age tied to the password. */
function setPassword(login: LoginRecord, next: string): void {
  login.passwordChangedAt ??= login.updatedAt ?? login.createdAt
  if (next === login.password) return
  const now = Date.now()
  login.passwordHistory = [{ password: login.password, replacedAt: now }, ...(login.passwordHistory ?? [])].slice(
    0,
    PASSWORD_HISTORY_LIMIT
  )
  login.passwordChangedAt = now
  login.password = next
}

function passwordAge(login: LoginRecord): number {
  return login.passwordChangedAt ?? login.updatedAt ?? login.createdAt
}

interface LoginRecord {
  id: string
  service: string
  username: string
  password: string
  url?: string
  notes?: string
  /** Base32 TOTP secret (or normalized from otpauth URI). Never sent in list summaries. */
  totpSecret?: string
  /** Replaced passwords, newest first. Old vaults lack it. */
  passwordHistory?: PasswordHistoryEntry[]
  /** When the password last changed; other edits bump updatedAt only. Old vaults lack it. */
  passwordChangedAt?: number
  createdAt: number
  updatedAt: number
  deletedAt?: number
  favorite?: boolean
  labelIds?: string[]
}

interface LabelRecord {
  id: string
  name: string
  color: string // hex, e.g. #2DD4BF
  createdAt: number
}

interface RecoveryCodeRecord {
  id: string
  service: string
  codes: string[]
  /** Codes already spent. Stored by value so editing the list keeps the marks. Old vaults lack it. */
  usedCodes?: string[]
  notes?: string
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

interface SecureNoteRecord {
  id: string
  title: string
  content: string
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

interface BookmarkRecord {
  id: string
  title: string
  url: string
  folder?: string
  createdAt: number
  updatedAt: number
  deletedAt?: number
  visitCount?: number
  lastVisitedAt?: number
  previewTitle?: string
  previewDescription?: string
  previewImage?: string
  previewFetchedAt?: number
  /** Explicit per-bookmark override; when unset, sensitivity is inherited from the folder. */
  isSensitive?: boolean
  /** From the most recent preview fetch or "check for dead links" pass. */
  linkStatus?: LinkCheckStatus
  linkCheckedAt?: number
}

export interface LabelSummary {
  id: string
  name: string
  color: string
  createdAt: number
}

// Rotated through when a label is created without an explicit color (e.g. AI suggestions).
const LABEL_COLOR_PALETTE = [
  '#2DD4BF', // teal
  '#F59E0B', // amber
  '#F87171', // red
  '#A78BFA', // violet
  '#60A5FA', // blue
  '#34D399', // green
  '#F472B6', // pink
  '#FBBF24', // yellow
  '#818CF8', // indigo
  '#FB923C' // orange
]

// Masked shapes sent to the renderer — the secret field never leaves the main
// process except through the explicit, biometric-gated reveal/copy calls.
export interface ApiKeySummary {
  id: string
  project: string
  name: string
  notes?: string
  envFile?: string
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  expiresAt?: number
}

export interface LoginSummary {
  id: string
  service: string
  username: string
  url?: string
  notes?: string
  createdAt: number
  updatedAt: number
  favorite: boolean
  labelIds: string[]
  hasTotp: boolean
  historyCount: number
}

export type TrashKind = 'key' | 'login' | 'recovery' | 'note' | 'bookmark'

export interface TrashItem {
  kind: TrashKind
  id: string
  title: string
  subtitle: string
  deletedAt: number
  expiresAt: number
}

export interface StorageInfo {
  vaultPath: string
  vaultBytes: number
  recoveryEnabled: boolean
  trashCount: number
  retentionDays: number
  counts: {
    apiKeys: number
    logins: number
    recoveryCodes: number
    secureNotes: number
    bookmarks: number
  }
}

export interface RecoveryCodeSummary {
  id: string
  service: string
  codeCount: number
  /** Positions of codes already used. Not secret. */
  usedIndexes: number[]
  notes?: string
  createdAt: number
  updatedAt: number
}

export interface SecureNoteSummary {
  id: string
  title: string
  contentLength: number
  createdAt: number
  updatedAt: number
}

/** The full URL is only released through the auth-gated reveal/copy/open handlers; the list sees the host only. */
export interface BookmarkSummary {
  id: string
  title: string
  host: string
  folder?: string
  createdAt: number
  updatedAt: number
  visitCount: number
  lastVisitedAt?: number
  previewTitle?: string
  previewDescription?: string
  previewImage?: string
  previewFetchedAt?: number
  /** Effective sensitivity (own override, else inherited from the folder) — drives blurring in the UI. */
  sensitive: boolean
  isSensitive?: boolean
  linkStatus?: LinkCheckStatus
  linkCheckedAt?: number
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

function toBookmarkSummary(r: BookmarkRecord, sensitiveFolders: string[]): BookmarkSummary {
  const sensitive = r.isSensitive ?? (r.folder ? sensitiveFolders.includes(r.folder) : false)
  return {
    id: r.id,
    title: r.title,
    host: hostOf(r.url),
    folder: r.folder,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt,
    visitCount: r.visitCount ?? 0,
    lastVisitedAt: r.lastVisitedAt,
    previewTitle: r.previewTitle,
    previewDescription: r.previewDescription,
    previewImage: r.previewImage,
    previewFetchedAt: r.previewFetchedAt,
    sensitive,
    isSensitive: r.isSensitive,
    linkStatus: r.linkStatus,
    linkCheckedAt: r.linkCheckedAt
  }
}

function toApiKeySummary(r: ApiKeyRecord): ApiKeySummary {
  return {
    id: r.id,
    project: r.project,
    name: r.name,
    notes: r.notes,
    envFile: r.envFile,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt,
    lastUsedAt: r.lastUsedAt,
    expiresAt: r.expiresAt
  }
}

function toLoginSummary(r: LoginRecord): LoginSummary {
  return {
    id: r.id,
    service: r.service,
    username: r.username,
    url: r.url,
    notes: r.notes,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt,
    favorite: r.favorite ?? false,
    labelIds: r.labelIds ?? [],
    hasTotp: Boolean(r.totpSecret),
    historyCount: r.passwordHistory?.length ?? 0
  }
}

function toLabelSummary(r: LabelRecord): LabelSummary {
  return { id: r.id, name: r.name, color: r.color, createdAt: r.createdAt }
}

function toRecoveryCodeSummary(r: RecoveryCodeRecord): RecoveryCodeSummary {
  return {
    id: r.id,
    service: r.service,
    codeCount: r.codes.length,
    usedIndexes: r.codes.flatMap((c, i) => (r.usedCodes?.includes(c) ? [i] : [])),
    notes: r.notes,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt
  }
}

function toSecureNoteSummary(r: SecureNoteRecord): SecureNoteSummary {
  return {
    id: r.id,
    title: r.title,
    contentLength: r.content.length,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt
  }
}

interface VaultData {
  apiKeys: ApiKeyRecord[]
  logins: LoginRecord[]
  labels: LabelRecord[]
  recoveryCodes: RecoveryCodeRecord[]
  secureNotes: SecureNoteRecord[]
  bookmarks: BookmarkRecord[]
  /** Folder names whose bookmarks are blurred by default until revealed in the UI. */
  sensitiveFolders: string[]
  /** Key pair for saves the Chrome extension queues while Vaultic is closed. Null until the extension asks. */
  queueKey: QueueKey | null
}

const EMPTY_VAULT: VaultData = {
  apiKeys: [],
  logins: [],
  labels: [],
  recoveryCodes: [],
  secureNotes: [],
  bookmarks: [],
  sensitiveFolders: [],
  queueKey: null
}

function vaultPath(): string {
  return join(app.getPath('userData'), 'vault.enc')
}

export function backupsDir(): string {
  return join(app.getPath('userData'), 'backups')
}

function recoveryPath(): string {
  return join(app.getPath('userData'), 'recovery.enc')
}

/**
 * Write then rename so a crash mid-write cannot leave a truncated vault.enc.
 * Same-filesystem rename is atomic on macOS.
 */
async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`
  await writeFile(tmpPath, contents, 'utf8')
  const handle = await open(tmpPath, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmpPath, filePath)
}

class VaultStore {
  private data: VaultData | null = null
  private key: Buffer | null = null
  private salt: Buffer | null = null
  // Serializes writes so concurrent mutators (e.g. several background preview
  // fetches finishing around the same time) can't race each other's persist()
  // and have an older snapshot's write clobber a newer one on disk.
  private persistChain: Promise<void> = Promise.resolve()

  get isUnlocked(): boolean {
    return this.data !== null && this.key !== null
  }

  hasVault(): boolean {
    return existsSync(vaultPath())
  }

  async createVault(masterPassword: string): Promise<void> {
    const salt = generateSalt()
    const key = await deriveKey(masterPassword, salt)
    this.data = { ...EMPTY_VAULT }
    this.key = key
    this.salt = salt
    await this.persist()
  }

  /** Throws on wrong password. */
  async unlock(masterPassword: string): Promise<void> {
    const raw = await readFile(vaultPath(), 'utf8')
    const encrypted: EncryptedVault = JSON.parse(raw)
    const { plaintext, key } = await decryptVault(encrypted, masterPassword)
    const data: VaultData = JSON.parse(plaintext)
    if (!data.labels) data.labels = [] // vaults created before labels existed
    if (!data.recoveryCodes) data.recoveryCodes = [] // vaults created before recovery codes existed
    if (!data.secureNotes) data.secureNotes = [] // vaults created before secure notes existed
    if (!data.bookmarks) data.bookmarks = [] // vaults created before bookmarks existed
    if (!data.sensitiveFolders) data.sensitiveFolders = [] // vaults created before sensitivity existed
    if (!data.queueKey) data.queueKey = null // vaults created before the extension queue existed
    this.data = data
    this.key = key
    this.salt = Buffer.from(encrypted.salt, 'hex')
    await this.purgeOldTrash()
  }

  /** Unlock using a raw key previously cached in the OS keychain (skips scrypt). */
  async unlockWithKey(key: Buffer): Promise<void> {
    const raw = await readFile(vaultPath(), 'utf8')
    const encrypted: EncryptedVault = JSON.parse(raw)
    const plaintext = decryptWithKey(encrypted, key)
    const data: VaultData = JSON.parse(plaintext)
    if (!data.labels) data.labels = [] // vaults created before labels existed
    if (!data.recoveryCodes) data.recoveryCodes = [] // vaults created before recovery codes existed
    if (!data.secureNotes) data.secureNotes = [] // vaults created before secure notes existed
    if (!data.bookmarks) data.bookmarks = [] // vaults created before bookmarks existed
    if (!data.sensitiveFolders) data.sensitiveFolders = [] // vaults created before sensitivity existed
    if (!data.queueKey) data.queueKey = null // vaults created before the extension queue existed
    this.data = data
    this.key = key
    this.salt = Buffer.from(encrypted.salt, 'hex')
    await this.purgeOldTrash()
  }

  getRawKey(): Buffer | null {
    return this.key
  }

  /**
   * Re-derives the vault key from the given password and compares it to the
   * currently unlocked key. Used as a Touch ID fallback for sensitive actions.
   */
  async verifyMasterPassword(masterPassword: string): Promise<boolean> {
    if (!this.key || !this.salt) return false
    const derived = await deriveKey(masterPassword, this.salt)
    if (derived.length !== this.key.length) return false
    return timingSafeEqual(derived, this.key)
  }

  lock(): void {
    this.data = null
    this.key = null
    this.salt = null
  }

  hasRecovery(): boolean {
    return existsSync(recoveryPath())
  }

  /**
   * Wraps the vault's raw AES key with a second, independent passphrase —
   * like a second LUKS keyslot. Requires the vault to already be unlocked.
   * From then on, EITHER the master password OR this recovery passphrase can
   * unlock the vault; each is stored/verified completely independently.
   */
  async setupRecovery(passphrase: string): Promise<void> {
    const key = this.getRawKey()
    if (!key) throw new Error('Vault is locked')
    const wrapped = await encryptVault(key.toString('hex'), passphrase)
    await writeFileAtomic(recoveryPath(), JSON.stringify(wrapped))
  }

  async clearRecovery(): Promise<void> {
    if (existsSync(recoveryPath())) await unlink(recoveryPath())
  }

  /** Returns the recovery keyslot's raw JSON so it can be backed up externally (e.g. printed). */
  async exportRecoveryKit(): Promise<string | null> {
    if (!existsSync(recoveryPath())) return null
    return readFile(recoveryPath(), 'utf8')
  }

  /** Throws on wrong recovery passphrase, or if recovery was never set up. */
  async unlockWithRecovery(passphrase: string): Promise<void> {
    if (!existsSync(recoveryPath())) throw new Error('Recovery access is not set up.')
    const raw = await readFile(recoveryPath(), 'utf8')
    const wrapped: EncryptedVault = JSON.parse(raw)
    const { plaintext: rawKeyHex } = await decryptVault(wrapped, passphrase)
    await this.unlockWithKey(Buffer.from(rawKeyHex, 'hex'))
  }

  private ensureUnlocked(): VaultData {
    if (!this.data || !this.key || !this.salt) throw new Error('Vault is locked')
    return this.data
  }

  private async persist(): Promise<void> {
    // Snapshot data, key and salt now, so a lock() before the queued write runs can't drop the change.
    // Writes are chained, so the last write on disk is the most recent state.
    if (!this.data || !this.key || !this.salt) throw new Error('Vault is locked')
    const plaintext = JSON.stringify(this.data)
    const key = this.key
    const salt = this.salt
    const next = this.persistChain.then(() => this.writeVault(plaintext, key, salt))
    // Swallow here so one failed write doesn't permanently break the chain for
    // later callers; each caller still sees its own rejection via `next`.
    this.persistChain = next.catch(() => {})
    return next
  }

  private async writeVault(plaintext: string, key: Buffer, salt: Buffer): Promise<void> {
    const dir = app.getPath('userData')
    if (!existsSync(dir)) await mkdir(dir, { recursive: true })
    const encrypted = await encryptVaultWithKey(plaintext, key, salt)
    await this.backupBeforeFirstWriteOfDay().catch((err) => console.error('[backup]', err))
    await writeFileAtomic(vaultPath(), JSON.stringify(encrypted))
  }

  /** Copies the vault (ciphertext) as it was before today's first change, keeping the last BACKUPS_KEPT days. */
  private async backupBeforeFirstWriteOfDay(): Promise<void> {
    if (!existsSync(vaultPath())) return
    const dir = backupsDir()
    const stamp = new Date().toISOString().slice(0, 10)
    const target = join(dir, `vault-${stamp}.enc`)
    if (existsSync(target)) return
    await this.backupVault(target)
    const days = (await readdir(dir)).filter((f) => /^vault-\d{4}-\d{2}-\d{2}\.enc$/.test(f)).sort()
    for (const old of days.slice(0, -BACKUPS_KEPT)) {
      await unlink(join(dir, old))
      const companion = join(dir, old.replace(/\.enc$/, '.recovery.enc'))
      if (existsSync(companion)) await unlink(companion)
    }
  }

  /** Permanently drops anything soft-deleted more than 30 days ago. Runs on every unlock. */
  private async purgeOldTrash(): Promise<void> {
    const data = this.ensureUnlocked()
    const cutoff = Date.now() - TRASH_RETENTION_MS_INTERNAL
    const before =
      data.apiKeys.length + data.logins.length + data.recoveryCodes.length + data.secureNotes.length + data.bookmarks.length
    data.apiKeys = data.apiKeys.filter((k) => !k.deletedAt || k.deletedAt > cutoff)
    data.logins = data.logins.filter((l) => !l.deletedAt || l.deletedAt > cutoff)
    data.recoveryCodes = data.recoveryCodes.filter((r) => !r.deletedAt || r.deletedAt > cutoff)
    data.secureNotes = data.secureNotes.filter((n) => !n.deletedAt || n.deletedAt > cutoff)
    data.bookmarks = data.bookmarks.filter((b) => !b.deletedAt || b.deletedAt > cutoff)
    if (data.apiKeys.length + data.logins.length + data.recoveryCodes.length + data.secureNotes.length + data.bookmarks.length !== before) {
      await this.persist()
    }
  }

  listApiKeys(): ApiKeySummary[] {
    return this.ensureUnlocked()
      .apiKeys.filter((k) => !k.deletedAt)
      .map(toApiKeySummary)
  }

  listLogins(): LoginSummary[] {
    return this.ensureUnlocked()
      .logins.filter((l) => !l.deletedAt)
      .map(toLoginSummary)
  }

  listRecoveryCodes(): RecoveryCodeSummary[] {
    return this.ensureUnlocked()
      .recoveryCodes.filter((r) => !r.deletedAt)
      .map(toRecoveryCodeSummary)
  }

  listSecureNotes(): SecureNoteSummary[] {
    return this.ensureUnlocked()
      .secureNotes.filter((n) => !n.deletedAt)
      .map(toSecureNoteSummary)
  }

  listBookmarks(): BookmarkSummary[] {
    const data = this.ensureUnlocked()
    return data.bookmarks.filter((b) => !b.deletedAt).map((b) => toBookmarkSummary(b, data.sensitiveFolders))
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getBookmark(id: string): { title: string; url: string; folder?: string } | null {
    const b = this.ensureUnlocked().bookmarks.find((x) => x.id === id && !x.deletedAt)
    return b ? { title: b.title, url: b.url, folder: b.folder } : null
  }

  /** Normalized URLs already stored — lets the import UI flag duplicates without exposing them. */
  hasBookmarkUrl(url: string): boolean {
    return this.ensureUnlocked().bookmarks.some((b) => !b.deletedAt && b.url === url)
  }

  /**
   * Bookmarks never attempted for a preview yet — feeds the background backfill
   * queue. Biometric-gated in ipc-handlers before this is called (returns real URLs).
   */
  listBookmarksMissingPreview(): Array<{ id: string; url: string; title: string }> {
    return this.ensureUnlocked()
      .bookmarks.filter((b) => !b.deletedAt && !b.previewFetchedAt)
      .map((b) => ({ id: b.id, url: b.url, title: b.title }))
  }

  /**
   * Bookmarks with no thumbnail yet, regardless of past attempts — feeds the
   * manual "Refetch all" button, so a prior failed/empty attempt gets retried
   * (worthwhile after extraction logic improves). Biometric-gated in
   * ipc-handlers before this is called (returns real URLs).
   */
  listBookmarksWithoutImage(): Array<{ id: string; url: string; title: string }> {
    return this.ensureUnlocked()
      .bookmarks.filter((b) => !b.deletedAt && !b.previewImage)
      .map((b) => ({ id: b.id, url: b.url, title: b.title }))
  }

  /**
   * Every live bookmark — feeds the manual "Check for dead links" action, which
   * (unlike the preview backfill) must re-check links that already have a fine
   * thumbnail, since a site can die well after its preview was first fetched.
   * Biometric-gated in ipc-handlers before this is called (returns real URLs).
   */
  listAllBookmarksForLinkCheck(): Array<{ id: string; url: string; title: string }> {
    return this.ensureUnlocked()
      .bookmarks.filter((b) => !b.deletedAt)
      .map((b) => ({ id: b.id, url: b.url, title: b.title }))
  }

  listSensitiveFolders(): string[] {
    return [...this.ensureUnlocked().sensitiveFolders]
  }

  async setFolderSensitive(folder: string, sensitive: boolean): Promise<void> {
    const data = this.ensureUnlocked()
    const next = new Set(data.sensitiveFolders)
    if (sensitive) next.add(folder)
    else next.delete(folder)
    data.sensitiveFolders = [...next]
    await this.persist()
  }

  async setBookmarkSensitive(id: string, sensitive: boolean): Promise<BookmarkSummary | null> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id && !x.deletedAt)
    if (!b) return null
    b.isSensitive = sensitive
    await this.persist()
    return toBookmarkSummary(b, data.sensitiveFolders)
  }

  async setBookmarkFolder(id: string, folder: string | undefined): Promise<BookmarkSummary | null> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id && !x.deletedAt)
    if (!b) return null
    b.folder = folder
    await this.persist()
    return toBookmarkSummary(b, data.sensitiveFolders)
  }

  /** Renames a folder for every bookmark in it at once. Returns how many were updated. */
  async renameBookmarkFolder(oldName: string, newName: string): Promise<number> {
    const data = this.ensureUnlocked()
    let count = 0
    for (const b of data.bookmarks) {
      if (!b.deletedAt && b.folder === oldName) {
        b.folder = newName
        count++
      }
    }
    if (data.sensitiveFolders.includes(oldName)) {
      data.sensitiveFolders = [...new Set(data.sensitiveFolders.map((f) => (f === oldName ? newName : f)))]
    }
    if (count > 0) await this.persist()
    return count
  }

  /** Biometric-gated in ipc-handlers before this is called. Feeds the leak scan, which returns locations only. */
  getApiKeySecrets(): Array<{ name: string; project: string; value: string }> {
    return this.ensureUnlocked()
      .apiKeys.filter((k) => !k.deletedAt)
      .map((k) => ({ name: k.name, project: k.project, value: k.value }))
  }

  /** Call after a gated reveal/copy/injection so the lifecycle view can show staleness. */
  async markApiKeysUsed(ids: string[]): Promise<void> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    for (const k of data.apiKeys) if (ids.includes(k.id)) k.lastUsedAt = now
    await this.persist()
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getApiKeyValue(id: string): string | null {
    const data = this.ensureUnlocked()
    return data.apiKeys.find((k) => k.id === id)?.value ?? null
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getLoginPassword(id: string): string | null {
    const data = this.ensureUnlocked()
    return data.logins.find((l) => l.id === id)?.password ?? null
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getRecoveryCodes(id: string): string[] | null {
    const data = this.ensureUnlocked()
    return data.recoveryCodes.find((r) => r.id === id)?.codes ?? null
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getSecureNoteContent(id: string): string | null {
    const data = this.ensureUnlocked()
    return data.secureNotes.find((n) => n.id === id)?.content ?? null
  }

  /** Biometric-gated in ipc-handlers before this is called (used for bulk export). */
  getLoginsByIds(
    ids: string[]
  ): Array<{ service: string; url?: string; username: string; password: string; notes?: string }> {
    const data = this.ensureUnlocked()
    const idSet = new Set(ids)
    return data.logins
      .filter((l) => idSet.has(l.id))
      .map((l) => ({ service: l.service, url: l.url, username: l.username, password: l.password, notes: l.notes }))
  }

  async addApiKey(entry: Omit<ApiKeyRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<ApiKeySummary> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full: ApiKeyRecord = { ...entry, id: randomUUID(), createdAt: now, updatedAt: now }
    data.apiKeys.push(full)
    await this.persist()
    return toApiKeySummary(full)
  }

  /** True when an entry names a key already in the vault, so importing it would replace a value. */
  wouldReplaceApiKey(entries: Array<{ project: string; name: string; envFile?: string }>): boolean {
    return entries.some((e) => this.findApiKey(e) !== undefined)
  }

  private findApiKey(e: { project: string; name: string; envFile?: string }): ApiKeyRecord | undefined {
    return this.ensureUnlocked().apiKeys.find(
      (k) => !k.deletedAt && k.project === e.project && k.name === e.name && k.envFile === e.envFile
    )
  }

  async addApiKeys(entries: Array<Omit<ApiKeyRecord, 'id' | 'createdAt' | 'updatedAt'>>): Promise<ApiKeySummary[]> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const touched = entries.map((e) => {
      const existing = this.findApiKey(e)
      if (existing) {
        existing.value = e.value
        existing.updatedAt = now
        return existing
      }
      const full = { ...e, id: randomUUID(), createdAt: now, updatedAt: now }
      data.apiKeys.push(full)
      return full
    })
    await this.persist()
    return touched.map(toApiKeySummary)
  }

  async addLogin(entry: Omit<LoginRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<LoginSummary> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    let totpSecret = entry.totpSecret
    if (totpSecret) {
      const normalized = normalizeTotpSecret(totpSecret)
      if (!normalized) throw new Error('Invalid TOTP secret')
      totpSecret = normalized
    }
    const full: LoginRecord = {
      ...entry,
      totpSecret,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now
    }
    data.logins.push(full)
    await this.persist()
    return toLoginSummary(full)
  }

  async addLogins(entries: Array<Omit<LoginRecord, 'id' | 'createdAt' | 'updatedAt'>>): Promise<LoginSummary[]> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full = entries.map((e) => ({ ...e, id: randomUUID(), createdAt: now, updatedAt: now }))
    data.logins.push(...full)
    await this.persist()
    return full.map(toLoginSummary)
  }

  async addRecoveryCode(
    entry: Omit<RecoveryCodeRecord, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<RecoveryCodeSummary> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full: RecoveryCodeRecord = { ...entry, id: randomUUID(), createdAt: now, updatedAt: now }
    data.recoveryCodes.push(full)
    await this.persist()
    return toRecoveryCodeSummary(full)
  }

  async addRecoveryCodesBatch(
    entries: Array<Omit<RecoveryCodeRecord, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<RecoveryCodeSummary[]> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full = entries.map((e) => ({ ...e, id: randomUUID(), createdAt: now, updatedAt: now }))
    data.recoveryCodes.push(...full)
    await this.persist()
    return full.map(toRecoveryCodeSummary)
  }

  async addSecureNote(entry: Omit<SecureNoteRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<SecureNoteSummary> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full: SecureNoteRecord = { ...entry, id: randomUUID(), createdAt: now, updatedAt: now }
    data.secureNotes.push(full)
    await this.persist()
    return toSecureNoteSummary(full)
  }

  async addBookmark(entry: { title: string; url: string; folder?: string }): Promise<BookmarkSummary> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const full: BookmarkRecord = { ...entry, id: randomUUID(), createdAt: now, updatedAt: now }
    data.bookmarks.push(full)
    await this.persist()
    return toBookmarkSummary(full, data.sensitiveFolders)
  }

  /** Skips URLs already in the vault. Returns how many were added vs skipped. */
  async addBookmarksBatch(
    entries: Array<{ title: string; url: string; folder?: string }>
  ): Promise<{ added: number; skipped: number; addedItems: Array<{ id: string; url: string; title: string }> }> {
    const data = this.ensureUnlocked()
    const seen = new Set(data.bookmarks.filter((b) => !b.deletedAt).map((b) => b.url))
    const now = Date.now()
    const addedItems: Array<{ id: string; url: string; title: string }> = []
    for (const e of entries) {
      if (seen.has(e.url)) continue
      seen.add(e.url)
      const id = randomUUID()
      data.bookmarks.push({ ...e, id, createdAt: now, updatedAt: now })
      addedItems.push({ id, url: e.url, title: e.title })
    }
    if (addedItems.length > 0) await this.persist()
    return { added: addedItems.length, skipped: entries.length - addedItems.length, addedItems }
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  async updateBookmark(
    id: string,
    patch: { title: string; url: string; folder?: string }
  ): Promise<BookmarkSummary> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id)
    if (!b) throw new Error('Bookmark not found')
    b.title = patch.title
    b.url = patch.url
    b.folder = patch.folder
    b.updatedAt = Date.now()
    await this.persist()
    return toBookmarkSummary(b, data.sensitiveFolders)
  }

  /** Called after a bookmark is actually opened (normal or incognito), never on a failed/cancelled open. */
  async recordBookmarkVisit(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id && !x.deletedAt)
    if (!b) return
    b.visitCount = (b.visitCount ?? 0) + 1
    b.lastVisitedAt = Date.now()
    await this.persist()
  }

  /** Biometric-gated in ipc-handlers before this is called (the fetch itself needs the real URL). */
  async saveBookmarkPreview(
    id: string,
    preview: { title?: string; description?: string; image?: string },
    linkStatus?: LinkCheckStatus,
    keepImage = false
  ): Promise<BookmarkSummary | null> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id && !x.deletedAt)
    if (!b) return null
    // A fetch that finds no image (site down, bot check) must not erase a preview that has one.
    // Background checks (keepImage) never replace one either: sites often swap in a generic image.
    // X is the exception: only a post's own media gets this far, so it may replace a stored card.
    let twitter = false
    try {
      twitter = /(^|\.)(twitter\.com|x\.com)$/i.test(new URL(b.url).hostname)
    } catch {
      /* ignore */
    }
    const replace = Boolean(preview.image) && (!keepImage || twitter || !b.previewImage)
    if (!b.previewImage || replace) {
      b.previewTitle = preview.title ?? b.previewTitle
      b.previewDescription = preview.description ?? b.previewDescription
      b.previewImage = preview.image
    }
    b.previewFetchedAt = Date.now()
    if (linkStatus) {
      b.linkStatus = linkStatus
      b.linkCheckedAt = Date.now()
    }
    // The stored title defaults to the raw URL when none was given — once we have a
    // real page title, adopt it so the list and edit form show it everywhere, not
    // just in the preview box.
    if (preview.title && (!b.title || b.title === b.url)) {
      b.title = preview.title
    }
    await this.persist()
    return toBookmarkSummary(b, data.sensitiveFolders)
  }

  async deleteBookmark(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id)
    if (b) b.deletedAt = Date.now()
    await this.persist()
  }

  async restoreBookmark(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const b = data.bookmarks.find((x) => x.id === id)
    if (b) b.deletedAt = undefined
    await this.persist()
  }

  /** Soft-delete — kept in storage so it can be restored (undo), swept after 30 days. */
  async deleteApiKey(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const key = data.apiKeys.find((k) => k.id === id)
    if (key) key.deletedAt = Date.now()
    await this.persist()
  }

  async restoreApiKey(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const key = data.apiKeys.find((k) => k.id === id)
    if (key) key.deletedAt = undefined
    await this.persist()
  }

  /** Soft-deletes every non-deleted key in a project. Returns the deleted ids for undo. */
  async deleteApiKeysByProject(project: string): Promise<string[]> {
    const data = this.ensureUnlocked()
    const now = Date.now()
    const ids: string[] = []
    for (const key of data.apiKeys) {
      if (key.project === project && !key.deletedAt) {
        key.deletedAt = now
        ids.push(key.id)
      }
    }
    await this.persist()
    return ids
  }

  async restoreApiKeys(ids: string[]): Promise<void> {
    const data = this.ensureUnlocked()
    const idSet = new Set(ids)
    for (const key of data.apiKeys) {
      if (idSet.has(key.id)) key.deletedAt = undefined
    }
    await this.persist()
  }

  /** Soft-delete — kept in storage so it can be restored (undo), swept after 30 days. */
  async deleteLogin(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === id)
    if (login) login.deletedAt = Date.now()
    await this.persist()
  }

  async restoreLogin(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === id)
    if (login) login.deletedAt = undefined
    await this.persist()
  }

  /** Soft-delete — kept in storage so it can be restored (undo), swept after 30 days. */
  async deleteRecoveryCode(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const entry = data.recoveryCodes.find((r) => r.id === id)
    if (entry) entry.deletedAt = Date.now()
    await this.persist()
  }

  async restoreRecoveryCode(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const entry = data.recoveryCodes.find((r) => r.id === id)
    if (entry) entry.deletedAt = undefined
    await this.persist()
  }

  /** Soft-delete — kept in storage so it can be restored (undo), swept after 30 days. */
  async deleteSecureNote(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const note = data.secureNotes.find((n) => n.id === id)
    if (note) note.deletedAt = Date.now()
    await this.persist()
  }

  async restoreSecureNote(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    const note = data.secureNotes.find((n) => n.id === id)
    if (note) note.deletedAt = undefined
    await this.persist()
  }

  /**
   * Plaintext passwords + timestamps for local-only analysis (strength/reuse/age
   * scoring). The caller must never forward the password itself — only derived
   * labels (e.g. "weak", "reused", "stale") may cross back over IPC.
   */
  getLoginsForLocalAnalysis(): Array<{ id: string; password: string; updatedAt: number }> {
    const data = this.ensureUnlocked()
    return data.logins
      .filter((l) => !l.deletedAt)
      .map((l) => ({ id: l.id, password: l.password, updatedAt: l.passwordChangedAt ?? l.updatedAt ?? l.createdAt }))
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  getPasswordHistory(id: string): PasswordHistoryEntry[] | null {
    return this.ensureUnlocked().logins.find((l) => l.id === id)?.passwordHistory ?? null
  }

  async setRecoveryCodeUsed(id: string, index: number, used: boolean): Promise<void> {
    const entry = this.ensureUnlocked().recoveryCodes.find((r) => r.id === id)
    const code = entry?.codes[index]
    if (!entry || code === undefined) throw new Error('Recovery code not found')
    const others = (entry.usedCodes ?? []).filter((c) => c !== code)
    entry.usedCodes = used ? [...others, code] : others
    await this.persist()
  }

  /** Metadata-only view for AI categorization — never includes username/password/notes. */
  getLoginsMetadata(): Array<{ id: string; service: string; url?: string }> {
    const data = this.ensureUnlocked()
    return data.logins.filter((l) => !l.deletedAt).map((l) => ({ id: l.id, service: l.service, url: l.url }))
  }

  /** Biometric-gated in ipc-handlers before this is called. */
  async updateLoginPassword(id: string, newPassword: string): Promise<void> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === id)
    if (!login) throw new Error('Login not found')
    setPassword(login, newPassword)
    login.updatedAt = Date.now()
    await this.persist()
  }

  get queueKeyId(): string | null {
    return this.ensureUnlocked().queueKey?.id ?? null
  }

  /** Not secret, so not gated: it only lets the extension add to its queue. */
  async getQueuePublicKey(): Promise<{ id: string; publicKey: string }> {
    if (!this.ensureUnlocked().queueKey) {
      const created = await generateQueueKey()
      // Re-read: the vault may have locked, or another request made a key, while this one was generated.
      const data = this.ensureUnlocked()
      if (!data.queueKey) {
        data.queueKey = created
        await this.persist()
      }
    }
    const { id, publicKey } = this.ensureUnlocked().queueKey!
    return { id, publicKey }
  }

  /** Results carry no detail beyond readable or not, so they are safe to return to the extension. */
  decryptQueuedItems(items: Array<{ id: string }>): {
    saves: QueuedSave[]
    results: Array<{ id: string; status: 'applied' | 'unreadable' }>
  } {
    const key = this.ensureUnlocked().queueKey
    const saves: QueuedSave[] = []
    const results = items.map((item) => {
      const save = key && decryptQueuedItem(item, key)
      if (save) saves.push(save)
      return { id: item.id, status: save ? ('applied' as const) : ('unreadable' as const) }
    })
    return { saves, results }
  }

  /** What applying a queued login would do. `changedAt` is when that login's password last changed. */
  private planQueuedLogin(
    save: QueuedLogin,
    changedAt: (login: LoginRecord) => number
  ): { action: 'add' | 'none' } | { action: 'update' | 'history'; login: LoginRecord } {
    const host = hostnameOf(save.url)
    const username = save.username.toLowerCase()
    const same = this.ensureUnlocked().logins.filter(
      (l) => !l.deletedAt && host !== null && hostnameOf(l.url) === host && l.username.toLowerCase() === username
    )
    if (same.some((l) => l.password === save.password)) return { action: 'none' }
    if (!username || same.length !== 1) return { action: 'add' }
    return { action: changedAt(same[0]) > save.queuedAt ? 'history' : 'update', login: same[0] }
  }

  /** Completes "Touch ID to …", so the user sees what a queued batch changes and where. */
  describeQueuedSaves(saves: QueuedSave[]): string {
    const count = { add: 0, update: 0, history: 0, none: 0, bookmark: 0 }
    for (const s of saves) count[s.kind === 'bookmark' ? 'bookmark' : this.planQueuedLogin(s, passwordAge).action]++
    const part = (n: number, verb: string, noun: string, rest = ''): string[] =>
      n > 0 ? [`${verb} ${n} ${noun}${n === 1 ? '' : 's'}${rest}`] : []
    const parts = [
      ...part(count.add, 'add', 'login'),
      ...part(count.update, 'update', 'password'),
      ...part(count.history, 'keep', 'older password', ' in history'),
      ...part(count.none, 'confirm', 'login'),
      ...part(count.bookmark, 'save', 'bookmark')
    ]
    const sites = [...new Set(saves.map((s) => hostnameOf(s.url) ?? 'unknown site'))]
    const more = sites.length > 3 ? ` and ${sites.length - 3} more` : ''
    return `${parts.join(', ')} saved in Chrome (${sites.slice(0, 3).join(', ')}${more})`
  }

  /**
   * Biometric-gated in browser-bridge before this is called. Safe to repeat: the extension resends a batch
   * whose reply was lost. Returns the bookmarks it added, for preview fetching.
   */
  async applyQueuedSaves(saves: QueuedSave[]): Promise<Array<QueuedBookmark & { id: string }>> {
    const data = this.ensureUnlocked()
    // Ages from before this batch, so two queued changes to one login don't conflict with each other.
    const ages = new Map(data.logins.map((l) => [l.id, passwordAge(l)]))
    const added: Array<QueuedBookmark & { id: string }> = []
    for (const save of [...saves].sort((a, b) => a.queuedAt - b.queuedAt)) {
      const now = Date.now()
      const base = { id: randomUUID(), createdAt: now, updatedAt: now }
      if (save.kind === 'bookmark') {
        if (this.hasBookmarkUrl(save.url)) continue
        data.bookmarks.push({ ...base, title: save.title || hostnameOf(save.url) || save.url, url: save.url })
        added.push({ ...save, id: base.id })
        continue
      }
      const plan = this.planQueuedLogin(save, (l) => ages.get(l.id) ?? 0)
      if (plan.action === 'add') {
        data.logins.push({
          ...base,
          service: save.service || hostnameOf(save.url) || 'Saved login',
          username: save.username,
          password: save.password,
          url: save.url
        })
      } else if (plan.action === 'update') {
        setPassword(plan.login, save.password)
        plan.login.updatedAt = now
      } else if (plan.action === 'history') {
        const history = plan.login.passwordHistory ?? []
        if (history.some((h) => h.password === save.password)) continue
        plan.login.passwordHistory = [{ password: save.password, replacedAt: now }, ...history].slice(
          0,
          PASSWORD_HISTORY_LIMIT
        )
      }
    }
    // Always, even with no change: an earlier attempt may have changed memory and then failed to write.
    await this.persist()
    return added
  }

  /** Biometric-gated in ipc-handlers before this is called (edit flow needs the current value prefilled). */
  async updateApiKey(
    id: string,
    patch: { project: string; name: string; value: string; notes?: string; expiresAt?: number }
  ): Promise<ApiKeySummary> {
    const data = this.ensureUnlocked()
    const key = data.apiKeys.find((k) => k.id === id)
    if (!key) throw new Error('API key not found')
    key.project = patch.project
    key.name = patch.name
    key.value = patch.value
    key.notes = patch.notes
    key.expiresAt = patch.expiresAt
    key.updatedAt = Date.now()
    await this.persist()
    return toApiKeySummary(key)
  }

  /** Biometric-gated in ipc-handlers before this is called (edit flow needs the current password prefilled). */
  async updateLogin(
    id: string,
    patch: {
      service: string
      username: string
      password: string
      url?: string
      notes?: string
      /** Pass null to clear; omit to leave unchanged; string to set/replace. */
      totpSecret?: string | null
    }
  ): Promise<LoginSummary> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === id)
    if (!login) throw new Error('Login not found')
    login.service = patch.service
    login.username = patch.username
    setPassword(login, patch.password)
    login.url = patch.url
    login.notes = patch.notes
    if (patch.totpSecret !== undefined) {
      if (patch.totpSecret === null || patch.totpSecret === '') {
        delete login.totpSecret
      } else {
        const normalized = normalizeTotpSecret(patch.totpSecret)
        if (!normalized) throw new Error('Invalid TOTP secret')
        login.totpSecret = normalized
      }
    }
    login.updatedAt = Date.now()
    await this.persist()
    return toLoginSummary(login)
  }

  /** Biometric-gated in ipc-handlers before this is called (edit flow needs the current codes prefilled). */
  async updateRecoveryCode(
    id: string,
    patch: { service: string; codes: string[]; notes?: string }
  ): Promise<RecoveryCodeSummary> {
    const data = this.ensureUnlocked()
    const entry = data.recoveryCodes.find((r) => r.id === id)
    if (!entry) throw new Error('Recovery codes not found')
    entry.service = patch.service
    entry.codes = patch.codes
    entry.notes = patch.notes
    entry.updatedAt = Date.now()
    await this.persist()
    return toRecoveryCodeSummary(entry)
  }

  /** Biometric-gated in ipc-handlers before this is called (edit flow needs the current content prefilled). */
  async updateSecureNote(id: string, patch: { title: string; content: string }): Promise<SecureNoteSummary> {
    const data = this.ensureUnlocked()
    const note = data.secureNotes.find((n) => n.id === id)
    if (!note) throw new Error('Secure note not found')
    note.title = patch.title
    note.content = patch.content
    note.updatedAt = Date.now()
    await this.persist()
    return toSecureNoteSummary(note)
  }

  async setLoginFavorite(id: string, favorite: boolean): Promise<LoginSummary> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === id)
    if (!login) throw new Error('Login not found')
    login.favorite = favorite
    await this.persist()
    return toLoginSummary(login)
  }

  listLabels(): LabelSummary[] {
    return this.ensureUnlocked()
      .labels.slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(toLabelSummary)
  }

  async addLabel(name: string, color?: string): Promise<LabelSummary> {
    const data = this.ensureUnlocked()
    const full: LabelRecord = {
      id: randomUUID(),
      name: name.trim(),
      color: color ?? LABEL_COLOR_PALETTE[data.labels.length % LABEL_COLOR_PALETTE.length],
      createdAt: Date.now()
    }
    data.labels.push(full)
    await this.persist()
    return toLabelSummary(full)
  }

  async updateLabel(id: string, patch: { name: string; color: string }): Promise<LabelSummary> {
    const data = this.ensureUnlocked()
    const label = data.labels.find((l) => l.id === id)
    if (!label) throw new Error('Label not found')
    label.name = patch.name.trim()
    label.color = patch.color
    await this.persist()
    return toLabelSummary(label)
  }

  /** Removing a label also strips it from every login it was assigned to. */
  async deleteLabel(id: string): Promise<void> {
    const data = this.ensureUnlocked()
    data.labels = data.labels.filter((l) => l.id !== id)
    for (const login of data.logins) {
      if (login.labelIds?.includes(id)) {
        login.labelIds = login.labelIds.filter((labelId) => labelId !== id)
      }
    }
    await this.persist()
  }

  async toggleLoginLabel(loginId: string, labelId: string): Promise<LoginSummary> {
    const data = this.ensureUnlocked()
    const login = data.logins.find((l) => l.id === loginId)
    if (!login) throw new Error('Login not found')
    const current = login.labelIds ?? []
    login.labelIds = current.includes(labelId)
      ? current.filter((id) => id !== labelId)
      : [...current, labelId]
    await this.persist()
    return toLoginSummary(login)
  }

  /**
   * Applies AI-suggested label names to logins, creating any label that
   * doesn't already exist (case-insensitive match) and unioning label ids
   * onto each login rather than overwriting its existing labels.
   */
  async applySuggestedLabels(suggestions: Array<{ loginId: string; labelNames: string[] }>): Promise<void> {
    const data = this.ensureUnlocked()
    const byLowerName = new Map(data.labels.map((l) => [l.name.toLowerCase(), l]))

    for (const { loginId, labelNames } of suggestions) {
      const login = data.logins.find((l) => l.id === loginId)
      if (!login) continue

      const labelIds = new Set(login.labelIds ?? [])
      for (const rawName of labelNames) {
        const name = rawName.trim()
        if (!name) continue
        let label = byLowerName.get(name.toLowerCase())
        if (!label) {
          label = {
            id: randomUUID(),
            name,
            color: LABEL_COLOR_PALETTE[data.labels.length % LABEL_COLOR_PALETTE.length],
            createdAt: Date.now()
          }
          data.labels.push(label)
          byLowerName.set(name.toLowerCase(), label)
        }
        labelIds.add(label.id)
      }
      login.labelIds = [...labelIds]
    }
    await this.persist()
  }

  getTotpSecret(id: string): string | null {
    const login = this.ensureUnlocked().logins.find((l) => l.id === id && !l.deletedAt)
    return login?.totpSecret ?? null
  }

  getTotpCode(id: string): { code: string; remainingSeconds: number } | null {
    const secret = this.getTotpSecret(id)
    if (!secret) return null
    return generateTotpCode(secret)
  }

  listTrash(): TrashItem[] {
    const data = this.ensureUnlocked()
    const items: TrashItem[] = []
    const retention = TRASH_RETENTION_MS_INTERNAL

    for (const k of data.apiKeys) {
      if (!k.deletedAt) continue
      items.push({
        kind: 'key',
        id: k.id,
        title: k.name,
        subtitle: k.project,
        deletedAt: k.deletedAt,
        expiresAt: k.deletedAt + retention
      })
    }
    for (const l of data.logins) {
      if (!l.deletedAt) continue
      items.push({
        kind: 'login',
        id: l.id,
        title: l.service,
        subtitle: l.username || '(no username)',
        deletedAt: l.deletedAt,
        expiresAt: l.deletedAt + retention
      })
    }
    for (const r of data.recoveryCodes) {
      if (!r.deletedAt) continue
      items.push({
        kind: 'recovery',
        id: r.id,
        title: r.service,
        subtitle: `${r.codes.length} code${r.codes.length === 1 ? '' : 's'}`,
        deletedAt: r.deletedAt,
        expiresAt: r.deletedAt + retention
      })
    }
    for (const n of data.secureNotes) {
      if (!n.deletedAt) continue
      items.push({
        kind: 'note',
        id: n.id,
        title: n.title,
        subtitle: 'Secure note',
        deletedAt: n.deletedAt,
        expiresAt: n.deletedAt + retention
      })
    }

    for (const b of data.bookmarks) {
      if (!b.deletedAt) continue
      items.push({
        kind: 'bookmark',
        id: b.id,
        title: b.title,
        subtitle: hostOf(b.url),
        deletedAt: b.deletedAt,
        expiresAt: b.deletedAt + retention
      })
    }

    return items.sort((a, b) => b.deletedAt - a.deletedAt)
  }

  async restoreTrashItem(kind: TrashKind, id: string): Promise<void> {
    if (kind === 'key') await this.restoreApiKey(id)
    else if (kind === 'login') await this.restoreLogin(id)
    else if (kind === 'recovery') await this.restoreRecoveryCode(id)
    else if (kind === 'bookmark') await this.restoreBookmark(id)
    else await this.restoreSecureNote(id)
  }

  async permanentlyDeleteTrashItem(kind: TrashKind, id: string): Promise<void> {
    const data = this.ensureUnlocked()
    if (kind === 'key') data.apiKeys = data.apiKeys.filter((k) => k.id !== id)
    else if (kind === 'login') data.logins = data.logins.filter((l) => l.id !== id)
    else if (kind === 'recovery') data.recoveryCodes = data.recoveryCodes.filter((r) => r.id !== id)
    else if (kind === 'bookmark') data.bookmarks = data.bookmarks.filter((b) => b.id !== id)
    else data.secureNotes = data.secureNotes.filter((n) => n.id !== id)
    await this.persist()
  }

  async emptyTrash(): Promise<number> {
    const data = this.ensureUnlocked()
    const before =
      data.apiKeys.length + data.logins.length + data.recoveryCodes.length + data.secureNotes.length + data.bookmarks.length
    data.apiKeys = data.apiKeys.filter((k) => !k.deletedAt)
    data.logins = data.logins.filter((l) => !l.deletedAt)
    data.recoveryCodes = data.recoveryCodes.filter((r) => !r.deletedAt)
    data.secureNotes = data.secureNotes.filter((n) => !n.deletedAt)
    data.bookmarks = data.bookmarks.filter((b) => !b.deletedAt)
    const removed =
      before -
      (data.apiKeys.length + data.logins.length + data.recoveryCodes.length + data.secureNotes.length + data.bookmarks.length)
    if (removed > 0) await this.persist()
    return removed
  }

  async getStorageInfo(): Promise<StorageInfo> {
    this.ensureUnlocked()
    const path = vaultPath()
    let vaultBytes = 0
    if (existsSync(path)) {
      vaultBytes = (await stat(path)).size
    }
    const trash = this.listTrash()
    return {
      vaultPath: path,
      vaultBytes,
      recoveryEnabled: this.hasRecovery(),
      trashCount: trash.length,
      retentionDays: Math.round(TRASH_RETENTION_MS_INTERNAL / (24 * 60 * 60 * 1000)),
      counts: {
        apiKeys: this.listApiKeys().length,
        logins: this.listLogins().length,
        recoveryCodes: this.listRecoveryCodes().length,
        secureNotes: this.listSecureNotes().length,
        bookmarks: this.listBookmarks().length
      }
    }
  }

  /** Copy vault.enc (and recovery.enc if present) next to the chosen backup path. */
  async backupVault(destVaultPath: string): Promise<{ vaultPath: string; recoveryPath?: string }> {
    if (!existsSync(vaultPath())) throw new Error('No vault file to back up')
    await mkdir(dirname(destVaultPath), { recursive: true })
    await copyFile(vaultPath(), destVaultPath)
    let copiedRecovery: string | undefined
    if (existsSync(recoveryPath())) {
      const recoveryDest = destVaultPath.replace(/\.enc$/i, '') + '.recovery.enc'
      await copyFile(recoveryPath(), recoveryDest)
      copiedRecovery = recoveryDest
    }
    return { vaultPath: destVaultPath, recoveryPath: copiedRecovery }
  }

  /**
   * Replace the on-disk vault with a backup file after verifying the password.
   * Locks the in-memory session — caller must unlock again.
   */
  async restoreVaultFromBackup(sourcePath: string, masterPassword: string): Promise<void> {
    const raw = await readFile(sourcePath, 'utf8')
    const companion = sourcePath.replace(/\.enc$/i, '') + '.recovery.enc'
    const recoveryRaw = existsSync(companion) ? await readFile(companion, 'utf8') : null
    await this.restoreVaultFromBlobs(raw, recoveryRaw, masterPassword)
  }

  /** The vault's raw ciphertext JSON (and recovery companion, if any) — same bytes a local backup copies. */
  async getBackupBlobs(): Promise<{ vaultJson: string; recoveryJson: string | null } | null> {
    if (!existsSync(vaultPath())) return null
    const vaultJson = await readFile(vaultPath(), 'utf8')
    const recoveryJson = existsSync(recoveryPath()) ? await readFile(recoveryPath(), 'utf8') : null
    return { vaultJson, recoveryJson }
  }

  /**
   * Replace the on-disk vault with the given ciphertext JSON after verifying the
   * password. Locks the in-memory session — caller must unlock again. Shared by
   * local-file restore and cloud-sync restore.
   */
  async restoreVaultFromBlobs(vaultJson: string, recoveryJson: string | null, masterPassword: string): Promise<void> {
    const encrypted: EncryptedVault = JSON.parse(vaultJson)
    // Throws if password is wrong or file is corrupt.
    await decryptVault(encrypted, masterPassword)

    // Queued behind pending writes so an older one can't land on top of the restored file.
    const next = this.persistChain.then(() => this.replaceVaultFiles(encrypted, recoveryJson))
    this.persistChain = next.catch(() => {})
    this.lock()
    await next
  }

  /** Keeps the replaced pair as pre-restore(.recovery).enc, which Restore accepts. Only the last one is kept. */
  private async replaceVaultFiles(encrypted: EncryptedVault, recoveryJson: string | null): Promise<void> {
    const dir = app.getPath('userData')
    if (!existsSync(dir)) await mkdir(dir, { recursive: true })
    const safetyVault = join(dir, 'pre-restore.enc')
    const safetyRecovery = join(dir, 'pre-restore.recovery.enc')

    let sameKey = false
    if (existsSync(vaultPath())) {
      const current: EncryptedVault = JSON.parse(await readFile(vaultPath(), 'utf8'))
      sameKey = current.salt === encrypted.salt
      await copyFile(vaultPath(), safetyVault)
      if (existsSync(recoveryPath())) await copyFile(recoveryPath(), safetyRecovery)
      else if (existsSync(safetyRecovery)) await unlink(safetyRecovery)
    }

    await writeFileAtomic(vaultPath(), JSON.stringify(encrypted))
    if (recoveryJson) await writeFileAtomic(recoveryPath(), recoveryJson)
    // The old keyslot wraps the old key: keeping it would show recovery as enabled when it can't unlock.
    else if (!sameKey) await this.clearRecovery()
  }

  /**
   * Re-encrypts the vault under a new master password. If recovery is enabled,
   * pass the recovery passphrase to re-wrap the new key; otherwise recovery is cleared.
   */
  async changeMasterPassword(
    currentPassword: string,
    newPassword: string,
    recoveryPassphrase?: string | null
  ): Promise<{ recoveryCleared: boolean }> {
    if (!(await this.verifyMasterPassword(currentPassword))) {
      throw new Error('Wrong current password')
    }
    if (newPassword.length < 8) throw new Error('New password must be at least 8 characters')

    const hadRecovery = this.hasRecovery()
    let recoveryCleared = false

    if (hadRecovery) {
      if (recoveryPassphrase) {
        // Verify passphrase unwraps to the current vault key before rotating.
        const raw = await readFile(recoveryPath(), 'utf8')
        const wrapped: EncryptedVault = JSON.parse(raw)
        const { plaintext: rawKeyHex } = await decryptVault(wrapped, recoveryPassphrase)
        const unwrapped = Buffer.from(rawKeyHex, 'hex')
        if (!this.key || unwrapped.length !== this.key.length || !timingSafeEqual(unwrapped, this.key)) {
          throw new Error('Wrong recovery passphrase')
        }
      } else {
        await this.clearRecovery()
        recoveryCleared = true
      }
    }

    // Derive the new recovery keyslot before touching disk, so the two files are written back to back
    // and a failure in either derivation leaves the old pair intact.
    const newSalt = generateSalt()
    const newKey = await deriveKey(newPassword, newSalt)
    const wrapped =
      hadRecovery && !recoveryCleared && recoveryPassphrase
        ? await encryptVault(newKey.toString('hex'), recoveryPassphrase)
        : null

    const previous = { key: this.key, salt: this.salt }
    this.key = newKey
    this.salt = newSalt
    try {
      await this.persist()
    } catch (err) {
      this.key = previous.key
      this.salt = previous.salt
      throw err
    }
    if (wrapped) await writeFileAtomic(recoveryPath(), JSON.stringify(wrapped))

    return { recoveryCleared }
  }
}

export const vaultStore = new VaultStore()
