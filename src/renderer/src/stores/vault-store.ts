import { create } from 'zustand'
import type {
  ApiKeySummary,
  LoginSummary,
  LabelSummary,
  RecoveryCodeSummary,
  SecureNoteSummary,
  BookmarkSummary
} from '../../../preload/api-types'

export type Section = 'keys' | 'logins' | 'recovery' | 'notes' | 'bookmarks' | 'analysis' | 'trash' | 'settings'

interface VaultUIState {
  unlocked: boolean
  hasVault: boolean
  section: Section
  search: string
  /** Bumped to ask PageHeader to focus the search field. */
  focusSearchToken: number
  apiKeys: ApiKeySummary[]
  logins: LoginSummary[]
  labels: LabelSummary[]
  recoveryCodes: RecoveryCodeSummary[]
  secureNotes: SecureNoteSummary[]
  bookmarks: BookmarkSummary[]
  /** Folder names currently marked sensitive (bookmarks in them blur by default). */
  sensitiveFolders: string[]
  /** Guards the once-per-unlock-session auto-backfill of missing bookmark previews. */
  bookmarkPreviewBackfillTriggered: boolean
  setUnlocked: (v: boolean) => void
  setHasVault: (v: boolean) => void
  setSection: (s: Section) => void
  setSearch: (q: string) => void
  requestFocusSearch: () => void
  setBookmarkPreviewBackfillTriggered: (v: boolean) => void
  refresh: () => Promise<void>
}

export const useVaultStore = create<VaultUIState>((set) => ({
  unlocked: false,
  hasVault: false,
  section: 'logins',
  search: '',
  focusSearchToken: 0,
  apiKeys: [],
  logins: [],
  labels: [],
  recoveryCodes: [],
  secureNotes: [],
  bookmarks: [],
  sensitiveFolders: [],
  bookmarkPreviewBackfillTriggered: false,
  setUnlocked: (v) =>
    set((s) =>
      v
        ? { unlocked: true, bookmarkPreviewBackfillTriggered: false }
        : {
            // Locked: drop every list so nothing from the vault stays in renderer memory.
            unlocked: false,
            bookmarkPreviewBackfillTriggered: s.bookmarkPreviewBackfillTriggered,
            apiKeys: [],
            logins: [],
            labels: [],
            recoveryCodes: [],
            secureNotes: [],
            bookmarks: [],
            sensitiveFolders: [],
            search: ''
          }
    ),
  setHasVault: (v) => set({ hasVault: v }),
  setSection: (s) => set({ section: s, search: '' }),
  setSearch: (q) => set({ search: q }),
  requestFocusSearch: () => set((s) => ({ focusSearchToken: s.focusSearchToken + 1 })),
  setBookmarkPreviewBackfillTriggered: (v) => set({ bookmarkPreviewBackfillTriggered: v }),
  refresh: async () => {
    const [apiKeys, logins, labels, recoveryCodes, secureNotes, bookmarks, sensitiveFolders] = await Promise.all([
      window.vaultAPI.listApiKeys(),
      window.vaultAPI.listLogins(),
      window.vaultAPI.listLabels(),
      window.vaultAPI.listRecoveryCodes(),
      window.vaultAPI.listSecureNotes(),
      window.vaultAPI.listBookmarks(),
      window.vaultAPI.listSensitiveFolders()
    ])
    set({ apiKeys, logins, labels, recoveryCodes, secureNotes, bookmarks, sensitiveFolders })
  }
}))
