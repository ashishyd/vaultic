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

export interface PasswordHistoryEntry {
  password: string
  replacedAt: number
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

export interface AppInfo {
  name: string
  version: string
}

export type UpdateCheckResult =
  | { status: 'current'; version: string; message: string }
  | { status: 'manual'; version: string; message: string }

export interface LabelSummary {
  id: string
  name: string
  color: string
  createdAt: number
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
  /** Effective sensitivity (own override, else inherited from the folder) — blur the thumbnail when true. */
  sensitive: boolean
  isSensitive?: boolean
  /** 'dead' = high-confidence gone (safe to suggest deleting); 'blocked' = inconclusive, never treated as dead. */
  linkStatus?: 'ok' | 'dead' | 'blocked'
  linkCheckedAt?: number
}

export interface BookmarkInput {
  title: string
  url: string
  folder?: string
}

export interface BrowserBookmark {
  key: string
  title: string
  url: string
  folder: string
  browser: string
  profile: string
  alreadyAdded: boolean
}

export interface BrowserBookmarkScanResult {
  bookmarks: BrowserBookmark[]
  /** True when macOS blocked reading a browser profile (Vaultic needs Full Disk Access). */
  permissionDenied: boolean
}

export interface LeakHit {
  filePath: string
  line: number
  name: string
  project: string
}

export interface LeakScanResult {
  hits: LeakHit[]
  envFileCount: number
  filesScanned: number
}

export interface ScannedFile {
  project: string
  filePath: string
  keys: Array<{ name: string; value: string }>
}

export interface ScannedRecoveryCodes {
  service: string
  filePath: string
  codes: string[]
}

export type ParseRecoveryCodesFileResult =
  | { success: true; service: string; codes: string[] }
  | { success: false; error: string }

export interface CsvLoginRow {
  service: string
  url?: string
  username: string
  password: string
  notes?: string
}

export type Strength = 'weak' | 'fair' | 'strong'

export interface PasswordAnalysis {
  id: string
  strength: Strength
  reused: boolean
  ageDays: number
  stale: boolean
}

export type AiCli = 'claude' | 'cursor-agent'

export type SuggestLabelsResult =
  | { success: true; suggestions: Record<string, string[]>; cli: AiCli; failedCount: number }
  | { success: false; error: string }

export interface AppSettings {
  /** Minutes of inactivity before the vault auto-locks. 0 = never. */
  autoLockMinutes: number
  /** Generator output: random characters, or five dictionary words. */
  passwordStyle: 'characters' | 'words'
  passwordLength: number
}

export interface VaultAPI {
  hasVault: () => Promise<boolean>
  isUnlocked: () => Promise<boolean>
  create: (masterPassword: string) => Promise<boolean>
  unlock: (masterPassword: string) => Promise<boolean>
  canUseBiometrics: () => Promise<boolean>
  unlockWithBiometrics: () => Promise<boolean>
  lock: () => Promise<boolean>

  listApiKeys: () => Promise<ApiKeySummary[]>
  listLogins: () => Promise<LoginSummary[]>
  listRecoveryCodes: () => Promise<RecoveryCodeSummary[]>
  listSecureNotes: () => Promise<SecureNoteSummary[]>
  listBookmarks: () => Promise<BookmarkSummary[]>
  addBookmark: (entry: BookmarkInput) => Promise<BookmarkSummary>
  deleteBookmark: (id: string) => Promise<void>
  restoreBookmark: (id: string) => Promise<void>
  /** Touch ID-gated; null if declined. */
  revealBookmarkUrl: (id: string) => Promise<BookmarkInput | null>
  copyBookmarkUrl: (id: string) => Promise<boolean>
  /** Touch ID-gated; opens in the default browser. */
  openBookmark: (id: string) => Promise<boolean>
  openBookmarkIncognito: (id: string) => Promise<{ ok: boolean; reason?: 'auth' | 'no-browser' }>
  fetchBookmarkPreview: (id: string) => Promise<BookmarkSummary | null>
  fetchMissingBookmarkPreviews: () => Promise<{ success: boolean; queued?: number; error?: string }>
  /**
   * Re-fetches previews for existing bookmarks (replaces the stored thumbnail when a
   * new image is found). Pass ids to refresh only those; omit to refresh all.
   */
  refetchAllBookmarkPreviews: (ids?: string[]) => Promise<{ success: boolean; queued?: number; error?: string }>
  /**
   * Opens an X window for the user to sign in, then saves each post's video still. Pass ids
   * to do only those; omit for every X post without one. Posts X says no longer exist are
   * moved to Trash and returned in `removed`. Resolves when the window closes.
   */
  collectXThumbnails: (ids?: string[]) => Promise<
    | { success: true; saved: number; removed: string[]; total: number; stopped?: 'closed' | 'misses' | 'failed' }
    | { success: false; error: string }
  >
  /** Re-verifies every bookmark's liveness (not just ones missing a thumbnail), flagging dead links. */
  checkDeadLinks: () => Promise<{ success: boolean; queued?: number; error?: string }>
  /** Clears the X session saved for the thumbnail collector. The next run asks you to sign in again. */
  signOutOfX: () => Promise<{ success: boolean; error?: string }>
  listSensitiveFolders: () => Promise<string[]>
  setFolderSensitive: (folder: string, sensitive: boolean) => Promise<{ success: boolean; error?: string }>
  setBookmarkSensitive: (id: string, sensitive: boolean) => Promise<BookmarkSummary | null>
  /** Moves a single bookmark into a folder (or removes it from one) without touching title/url. */
  setBookmarkFolder: (id: string, folder: string | undefined) => Promise<BookmarkSummary | null>
  /**
   * Opens a visible browser window on the bookmark's link so the user can solve a
   * CAPTCHA by hand, then captures the resulting page's preview using that session.
   * Returns null if Touch ID failed/was cancelled, `{ cancelled: true }` if the user
   * closed the window without capturing, otherwise the updated bookmark.
   */
  captureBookmarkPreviewInteractive: (
    id: string
  ) => Promise<{ cancelled: true } | { cancelled: false; bookmark: BookmarkSummary | null } | null>
  /** Renames a folder for every bookmark in it at once. */
  renameBookmarkFolder: (
    oldName: string,
    newName: string
  ) => Promise<{ success: boolean; count?: number; error?: string }>
  updateBookmark: (id: string, patch: BookmarkInput) => Promise<BookmarkSummary | null>
  scanBrowserBookmarks: () => Promise<BrowserBookmarkScanResult>
  importBookmarks: (entries: BookmarkInput[]) => Promise<{ added: number; skipped: number }>

  addApiKey: (entry: {
    project: string
    name: string
    value: string
    notes?: string
    envFile?: string
  }) => Promise<ApiKeySummary>
  addApiKeys: (
    entries: Array<{ project: string; name: string; value: string; notes?: string; envFile?: string }>
  ) => Promise<ApiKeySummary[]>
  addLogin: (entry: {
    service: string
    username: string
    password: string
    url?: string
    notes?: string
    totpSecret?: string
  }) => Promise<LoginSummary>
  addLogins: (
    entries: Array<{ service: string; username: string; password: string; url?: string; notes?: string }>
  ) => Promise<LoginSummary[]>
  addRecoveryCode: (entry: { service: string; codes: string[]; notes?: string }) => Promise<RecoveryCodeSummary>
  addRecoveryCodesBatch: (
    entries: Array<{ service: string; codes: string[]; notes?: string }>
  ) => Promise<RecoveryCodeSummary[]>
  addSecureNote: (entry: { title: string; content: string }) => Promise<SecureNoteSummary>

  deleteApiKey: (id: string) => Promise<void>
  deleteApiKeysByProject: (project: string) => Promise<string[]>
  deleteLogin: (id: string) => Promise<void>
  deleteRecoveryCode: (id: string) => Promise<void>
  deleteSecureNote: (id: string) => Promise<void>
  restoreApiKey: (id: string) => Promise<void>
  restoreApiKeys: (ids: string[]) => Promise<void>
  restoreLogin: (id: string) => Promise<void>
  restoreRecoveryCode: (id: string) => Promise<void>
  restoreSecureNote: (id: string) => Promise<void>

  /** True when a vault key is cached in the macOS Keychain for Touch ID unlock. */
  hasCachedKey: () => Promise<boolean>
  /** Removes the Keychain-cached vault key. Next unlock requires the master password. */
  clearCachedKey: () => Promise<boolean>

  /**
   * Completes a master-password re-prompt from the main process (Touch ID unavailable).
   * Pass null to cancel. Wrong passwords return ok: false without closing the request.
   */
  confirmMasterPassword: (
    requestId: string,
    password: string | null
  ) => Promise<{ ok: boolean; error?: string }>
  /** Subscribe to master-password re-prompt requests. Returns unsubscribe. */
  onNeedMasterPassword: (
    callback: (request: { requestId: string; reason: string }) => void
  ) => () => void

  // Biometric-gated (falls back to master-password re-prompt when Touch ID isn't available).
  revealApiKeyValue: (id: string) => Promise<string | null>
  revealPasswordHistory: (id: string) => Promise<PasswordHistoryEntry[] | null>
  setRecoveryCodeUsed: (id: string, index: number, used: boolean) => Promise<void>
  openLogin: (id: string) => Promise<boolean>
  revealLoginPassword: (id: string) => Promise<string | null>
  revealRecoveryCodes: (id: string) => Promise<string[] | null>
  revealSecureNoteContent: (id: string) => Promise<string | null>
  copyApiKeyValue: (id: string) => Promise<boolean>
  copyLoginPassword: (id: string) => Promise<boolean>
  copyRecoveryCode: (id: string, index: number) => Promise<boolean>
  copySecureNoteContent: (id: string) => Promise<boolean>
  exportLoginsCsv: (ids: string[]) => Promise<{ success: boolean; filePath?: string }>

  // Not gated — these aren't secrets.
  copyToClipboard: (value: string) => Promise<boolean>

  pickFolder: () => Promise<string | null>
  scanFolder: (folderPath: string) => Promise<ScannedFile[]>
  // Biometric-gated (matches against secret values; returns locations only).
  scanForLeaks: (folderPath: string) => Promise<LeakScanResult | null>
  scanFolderForRecoveryCodes: (folderPath: string) => Promise<ScannedRecoveryCodes[]>

  pickRecoveryCodesFile: () => Promise<string | null>
  parseRecoveryCodesFile: (filePath: string) => Promise<ParseRecoveryCodesFileResult>

  pickCsvFile: () => Promise<string | null>
  parseLoginsCsv: (filePath: string) => Promise<CsvLoginRow[]>
  deleteFile: (filePath: string) => Promise<boolean>

  // Local-only, no AI, no network.
  analyzePasswords: () => Promise<PasswordAnalysis[]>
  generateStrongPassword: (length?: number) => Promise<string>

  // AI-assisted — sends only {id, service, url} to a local CLI (claude or cursor-agent).
  checkAiCliAvailable: () => Promise<AiCli | null>
  suggestLabelsWithAi: () => Promise<SuggestLabelsResult>

  // Biometric-gated (modifies a stored secret).
  updateLoginPassword: (id: string, newPassword: string) => Promise<boolean>
  updateApiKey: (
    id: string,
    patch: { project: string; name: string; value: string; notes?: string; expiresAt?: number }
  ) => Promise<ApiKeySummary | null>
  updateLogin: (
    id: string,
    patch: {
      service: string
      username: string
      password: string
      url?: string
      notes?: string
      totpSecret?: string | null
    }
  ) => Promise<LoginSummary | null>
  updateRecoveryCode: (
    id: string,
    patch: { service: string; codes: string[]; notes?: string }
  ) => Promise<RecoveryCodeSummary | null>
  updateSecureNote: (id: string, patch: { title: string; content: string }) => Promise<SecureNoteSummary | null>

  setLoginFavorite: (id: string, favorite: boolean) => Promise<LoginSummary>

  /** Biometric-gated TOTP helpers — secret never leaves main process. */
  getTotpCode: (id: string) => Promise<{ code: string; remainingSeconds: number } | null>
  copyTotpCode: (id: string) => Promise<boolean>
  /** Reveal the raw TOTP secret for editing (gated). */
  revealTotpSecret: (id: string) => Promise<string | null>

  listTrash: () => Promise<TrashItem[]>
  restoreTrashItem: (kind: TrashKind, id: string) => Promise<void>
  permanentlyDeleteTrashItem: (kind: TrashKind, id: string) => Promise<boolean>
  emptyTrash: () => Promise<number>

  getStorageInfo: () => Promise<StorageInfo>
  backupVault: () => Promise<{ success: boolean; vaultPath?: string; recoveryPath?: string; error?: string }>
  pickVaultBackup: () => Promise<string | null>
  restoreVault: (
    sourcePath: string,
    masterPassword: string
  ) => Promise<{ success: boolean; error?: string }>
  cloudSyncStatus: () => Promise<{ configured: boolean; updatedAt: number | null; error?: string }>
  cloudSyncPush: () => Promise<{ success: boolean; error?: string }>
  cloudSyncPull: (masterPassword: string) => Promise<{ success: boolean; updatedAt?: number; error?: string }>
  changeMasterPassword: (
    currentPassword: string,
    newPassword: string,
    recoveryPassphrase?: string | null
  ) => Promise<{ success: boolean; recoveryCleared?: boolean; error?: string }>

  getAppInfo: () => Promise<AppInfo>
  checkForUpdates: () => Promise<UpdateCheckResult>

  getBridgeInfo: () => Promise<{
    port: number
    host: string
    token: string
    extensionId: string
    nativeHostName: string
  }>
  getLaunchAtLogin: () => Promise<boolean>
  setLaunchAtLogin: (openAtLogin: boolean) => Promise<boolean>
  getNativeHostInfo: () => Promise<{
    hostName: string
    extensionId: string
    manifestPath: string
    installed: boolean
    isDev: boolean
  }>
  installNativeHost: () => Promise<{ ok: boolean; path: string; error?: string }>
  openExtensionFolder: () => Promise<{ ok: boolean; path?: string; error?: string }>

  listLabels: () => Promise<LabelSummary[]>
  addLabel: (name: string, color?: string) => Promise<LabelSummary>
  updateLabel: (id: string, patch: { name: string; color: string }) => Promise<LabelSummary>
  deleteLabel: (id: string) => Promise<void>
  toggleLoginLabel: (loginId: string, labelId: string) => Promise<LoginSummary>

  getSettings: () => Promise<AppSettings>
  setSettings: (settings: AppSettings) => Promise<boolean>

  /** Fires when the main process auto-locks the vault due to inactivity. Returns an unsubscribe function. */
  onAutoLocked: (callback: () => void) => () => void

  /** Fires when background bookmark-preview fetches finish (debounced). Returns an unsubscribe function. */
  onBookmarksUpdated: (callback: () => void) => () => void
  /** Fires once the preview queue is idle after a fetch wave. */
  onPreviewsSettled: (callback: () => void) => () => void

  // Emergency recovery access — a second, independent unlock path (separate
  // passphrase + keyslot) in case the master password is forgotten.
  hasRecovery: () => Promise<boolean>
  setupRecovery: (passphrase: string) => Promise<boolean>
  clearRecovery: () => Promise<boolean>
  exportRecoveryKit: () => Promise<string | null>
  unlockWithRecovery: (passphrase: string) => Promise<boolean>

  // Best-effort local automation (AppleScript), not a secret — never gated.
  getFrontmostChromeTabUrl: () => Promise<string | null>
  getFrontmostBrowserTabUrl: () => Promise<{ url: string; browser: string } | null>
}
