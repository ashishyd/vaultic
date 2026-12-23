import { useEffect, useState, useCallback } from 'react'
import { useVaultStore } from './stores/vault-store'
import { useToastStore } from './stores/toast-store'
import { UnlockScreen } from './components/UnlockScreen'
import { Sidebar } from './components/Sidebar'
import { ApiKeyList } from './components/ApiKeyList'
import { LoginList } from './components/LoginList'
import { PasswordHealthView } from './components/PasswordHealthView'
import { RecoveryCodesView } from './components/RecoveryCodesView'
import { SecureNotesView } from './components/SecureNotesView'
import { BookmarksView } from './components/BookmarksView'
import { BookmarkFormModal } from './components/BookmarkFormModal'
import { ImportBookmarksModal } from './components/ImportBookmarksModal'
import { AddEntryModal } from './components/AddEntryModal'
import { ScanImportModal } from './components/ScanImportModal'
import { LeakScanModal } from './components/LeakScanModal'
import { ScanRecoveryCodesModal } from './components/ScanRecoveryCodesModal'
import { RecoveryCodesFormModal } from './components/RecoveryCodesFormModal'
import { SecureNoteFormModal } from './components/SecureNoteFormModal'
import { ImportLoginsModal } from './components/ImportLoginsModal'
import { EditEntryModal } from './components/EditEntryModal'
import { SettingsView } from './components/SettingsView'
import { ToastContainer } from './components/ToastContainer'
import { CommandPalette } from './components/CommandPalette'
import { LabelManagerModal } from './components/LabelManagerModal'
import { MasterPasswordPrompt } from './components/MasterPasswordPrompt'
import { TrashView } from './components/TrashView'

export interface EditTarget {
  kind: 'key' | 'login'
  id: string
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

export default function App(): JSX.Element {
  const { unlocked, hasVault, section, setUnlocked, setHasVault, refresh, setSection, requestFocusSearch } =
    useVaultStore()
  const push = useToastStore((s) => s.push)
  const [showAdd, setShowAdd] = useState(false)
  const [showScan, setShowScan] = useState(false)
  const [showLeakScan, setShowLeakScan] = useState(false)
  const [showImportLogins, setShowImportLogins] = useState(false)
  const [showPalette, setShowPalette] = useState(false)
  const [showLabelManager, setShowLabelManager] = useState(false)
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null)
  const [showAddRecoveryCodes, setShowAddRecoveryCodes] = useState(false)
  const [showScanRecoveryCodes, setShowScanRecoveryCodes] = useState(false)
  const [editRecoveryCodesId, setEditRecoveryCodesId] = useState<string | null>(null)
  const [showAddSecureNote, setShowAddSecureNote] = useState(false)
  const [editSecureNoteId, setEditSecureNoteId] = useState<string | null>(null)
  const [showAddBookmark, setShowAddBookmark] = useState(false)
  const [editBookmarkId, setEditBookmarkId] = useState<string | null>(null)
  const [showImportBookmarks, setShowImportBookmarks] = useState(false)

  useEffect(() => {
    window.vaultAPI.hasVault().then(setHasVault)
  }, [setHasVault])

  useEffect(() => {
    if (unlocked) refresh()
  }, [unlocked, refresh])

  useEffect(() => {
    const unsubscribe = window.vaultAPI.onAutoLocked(() => {
      setUnlocked(false)
      push('Vault locked due to inactivity', 'info')
    })
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    // Background bookmark-preview fetches (on add, or the missing-preview backfill)
    // finish asynchronously in the main process — re-list when they do.
    const unsubscribe = window.vaultAPI.onBookmarksUpdated(() => {
      void refresh()
    })
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Modals must not survive a lock: they would reopen after unlock and prompt again on their own.
  useEffect(() => {
    if (unlocked) return
    setShowAdd(false)
    setShowScan(false)
    setShowLeakScan(false)
    setShowImportLogins(false)
    setShowPalette(false)
    setShowLabelManager(false)
    setEditTarget(null)
    setShowAddRecoveryCodes(false)
    setShowScanRecoveryCodes(false)
    setEditRecoveryCodesId(null)
    setShowAddSecureNote(false)
    setEditSecureNoteId(null)
    setShowAddBookmark(false)
    setEditBookmarkId(null)
    setShowImportBookmarks(false)
  }, [unlocked])

  const handleLock = useCallback(async (): Promise<void> => {
    await window.vaultAPI.lock()
    setUnlocked(false)
  }, [setUnlocked])

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent): void {
      if (!unlocked) return

      const meta = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()

      if (meta && key === 'k') {
        e.preventDefault()
        setShowPalette((prev) => !prev)
        return
      }

      if (meta && key === 'l') {
        e.preventDefault()
        void handleLock()
        return
      }

      // `/` focuses the page search — skip when already typing in a field.
      if (e.key === '/' && !meta && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault()
        requestFocusSearch()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [unlocked, handleLock, requestFocusSearch])

  return (
    <>
      {!unlocked ? (
        <UnlockScreen
          hasVault={hasVault}
          onUnlocked={() => {
            setHasVault(true)
            setUnlocked(true)
          }}
        />
      ) : (
        <div className="flex h-screen">
          <Sidebar onLock={() => void handleLock()} onSettings={() => setSection('settings')} />
          <main className="flex-1 overflow-hidden">
            {section === 'keys' && (
              <ApiKeyList
                onEdit={(id) => setEditTarget({ kind: 'key', id })}
                onAdd={() => setShowAdd(true)}
                onScan={() => setShowScan(true)}
                onLeakScan={() => setShowLeakScan(true)}
              />
            )}
            {section === 'logins' && (
              <LoginList
                onEdit={(id) => setEditTarget({ kind: 'login', id })}
                onManageLabels={() => setShowLabelManager(true)}
                onAdd={() => setShowAdd(true)}
                onImportLogins={() => setShowImportLogins(true)}
              />
            )}
            {section === 'recovery' && (
              <RecoveryCodesView
                onEdit={(id) => setEditRecoveryCodesId(id)}
                onAdd={() => setShowAddRecoveryCodes(true)}
                onScan={() => setShowScanRecoveryCodes(true)}
              />
            )}
            {section === 'notes' && (
              <SecureNotesView onEdit={(id) => setEditSecureNoteId(id)} onAdd={() => setShowAddSecureNote(true)} />
            )}
            {section === 'bookmarks' && (
              <BookmarksView
                onEdit={(id) => setEditBookmarkId(id)}
                onAdd={() => setShowAddBookmark(true)}
                onImport={() => setShowImportBookmarks(true)}
              />
            )}
            {section === 'analysis' && <PasswordHealthView />}
            {section === 'trash' && <TrashView />}
            {section === 'settings' && <SettingsView />}
          </main>

          {showAdd && <AddEntryModal section={section} onClose={() => setShowAdd(false)} />}
          {showScan && <ScanImportModal onClose={() => setShowScan(false)} />}
          {showLeakScan && <LeakScanModal onClose={() => setShowLeakScan(false)} />}
          {showImportLogins && <ImportLoginsModal onClose={() => setShowImportLogins(false)} />}
          {editTarget && (
            <EditEntryModal kind={editTarget.kind} id={editTarget.id} onClose={() => setEditTarget(null)} />
          )}
          {showPalette && (
            <CommandPalette
              onClose={() => setShowPalette(false)}
              onNavigate={(s) => {
                setSection(s)
                setShowPalette(false)
              }}
              onSettings={() => {
                setSection('settings')
                setShowPalette(false)
              }}
              onLock={() => {
                setShowPalette(false)
                void handleLock()
              }}
            />
          )}
          {showLabelManager && <LabelManagerModal onClose={() => setShowLabelManager(false)} />}
          {showAddRecoveryCodes && (
            <RecoveryCodesFormModal onClose={() => setShowAddRecoveryCodes(false)} />
          )}
          {showScanRecoveryCodes && (
            <ScanRecoveryCodesModal onClose={() => setShowScanRecoveryCodes(false)} />
          )}
          {editRecoveryCodesId && (
            <RecoveryCodesFormModal id={editRecoveryCodesId} onClose={() => setEditRecoveryCodesId(null)} />
          )}
          {showAddBookmark && <BookmarkFormModal onClose={() => setShowAddBookmark(false)} />}
          {editBookmarkId && <BookmarkFormModal id={editBookmarkId} onClose={() => setEditBookmarkId(null)} />}
          {showImportBookmarks && <ImportBookmarksModal onClose={() => setShowImportBookmarks(false)} />}
          {showAddSecureNote && <SecureNoteFormModal onClose={() => setShowAddSecureNote(false)} />}
          {editSecureNoteId && (
            <SecureNoteFormModal id={editSecureNoteId} onClose={() => setEditSecureNoteId(null)} />
          )}
        </div>
      )}

      <MasterPasswordPrompt />
      <ToastContainer />
    </>
  )
}
