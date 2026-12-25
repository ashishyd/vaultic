import { ipcMain, clipboard, dialog, BrowserWindow, app, shell, nativeImage } from 'electron'
import { unlink, writeFile } from 'fs/promises'
import { resolve as resolvePath, join } from 'path'
import { vaultStore, backupsDir, type TrashKind } from './vault-store'
import { cacheKey, readCachedKey, clearCachedKey, hasCachedKey } from './keychain'
import { scanForEnvFiles, scanForRecoveryCodes, parseRecoveryCodesFile, findLeaks } from './scanner'
import { isBiometricsAvailable, promptBiometrics } from './biometric'
import { requireAuth, confirmMasterPassword } from './require-auth'
import { copyWithAutoClear } from './clipboard'
import { parseLoginsCsvFile, loginsToCsv } from './csv'
import { analyzeLogins, generateStrongPassword, generatePassphrase } from './password-strength'
import { suggestLabelsWithAi, detectAvailableCli } from './ai-cli'
import { readSettings, writeSettings, type AppSettings } from './settings'
import { getFrontmostChromeTabUrl, getFrontmostBrowserTabUrl } from './chrome'
import { scanBrowserBookmarks } from './chrome-bookmarks'
import { fetchLinkPreview } from './link-preview'
import { captureInteractivePreview } from './interactive-preview'
import { openUrlIncognito } from './incognito'
import { queuePreviewFetch, queuePreviewFetches, scheduleBroadcast } from './preview-queue'
import { collectXThumbnails, signOutOfX } from './x-thumbnails'
import { xPostId } from './rendered-page'
import { getCloudSyncStatus, pushVaultToCloud, pullVaultFromCloud } from './cloud-sync'
import { getBridgeInfo } from './browser-bridge'
import { installNativeMessagingHost, getNativeHostInstallInfo } from './native-host-install'


/** Paths returned by the CSV picker that the renderer may later ask to delete. */
const deletableImportPaths = new Set<string>()

function allowDeleteOfPickedFile(filePath: string): void {
  deletableImportPaths.add(resolvePath(filePath))
}

function takeDeletableImportPath(filePath: string): string | null {
  const resolved = resolvePath(filePath)
  if (deletableImportPaths.has(resolved)) {
    deletableImportPaths.delete(resolved)
    return resolved
  }
  return null
}

/** Accepts bare domains ("example.com"); only http(s) links are kept. */
function normalizeBookmarkUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const u = new URL(withScheme)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null
  } catch {
    return null
  }
}

export function registerVaultIpcHandlers(): void {
  ipcMain.handle('vault:hasVault', () => vaultStore.hasVault())

  ipcMain.handle('vault:isUnlocked', () => vaultStore.isUnlocked)

  ipcMain.handle('vault:create', async (_e, masterPassword: string) => {
    await vaultStore.createVault(masterPassword)
    const key = vaultStore.getRawKey()
    if (key) await cacheKey(key)
    return true
  })

  ipcMain.handle('vault:unlock', async (_e, masterPassword: string) => {
    await vaultStore.unlock(masterPassword)
    const key = vaultStore.getRawKey()
    if (key) await cacheKey(key)
    return true
  })

  ipcMain.handle('vault:canUseBiometrics', () => isBiometricsAvailable())

  ipcMain.handle('vault:hasCachedKey', () => hasCachedKey())

  /** Clears the Keychain-cached vault key so Touch ID unlock requires a master-password unlock first. */
  ipcMain.handle('vault:clearCachedKey', async () => {
    await clearCachedKey()
    return true
  })

  ipcMain.handle('vault:confirmMasterPassword', (_e, requestId: string, password: string | null) =>
    confirmMasterPassword(requestId, password)
  )

  /** Prompts Touch ID, then unlocks using the OS keychain-cached key. Used on app launch. */
  ipcMain.handle('vault:unlockWithBiometrics', async () => {
    if (!vaultStore.hasVault()) return false
    const cachedKey = await readCachedKey()
    if (!cachedKey) return false
    if (!isBiometricsAvailable()) return false
    const ok = await promptBiometrics('unlock Vaultic')
    if (!ok) return false
    try {
      await vaultStore.unlockWithKey(cachedKey)
      return true
    } catch {
      return false
    }
  })

  // Only clears the in-memory decrypted vault, requiring re-auth (password or
  // Touch ID) to unlock again. The Keychain-cached key is kept so Touch ID
  // keeps working across locks — clearing it would strand Touch ID until the
  // master password was typed once more, defeating the point of caching it.
  ipcMain.handle('vault:lock', async () => {
    vaultStore.lock()
    return true
  })

  ipcMain.handle('vault:listApiKeys', () => vaultStore.listApiKeys())
  ipcMain.handle('vault:listLogins', () => vaultStore.listLogins())
  ipcMain.handle('vault:listRecoveryCodes', () => vaultStore.listRecoveryCodes())
  ipcMain.handle('vault:listSecureNotes', () => vaultStore.listSecureNotes())

  ipcMain.handle(
    'vault:addApiKey',
    (_e, entry: { project: string; name: string; value: string; notes?: string; envFile?: string }) =>
      vaultStore.addApiKey(entry)
  )

  ipcMain.handle(
    'vault:addApiKeys',
    async (_e, entries: Array<{ project: string; name: string; value: string; notes?: string; envFile?: string }>) => {
      if (vaultStore.wouldReplaceApiKey(entries) && !(await requireAuth('replace these API keys'))) return []
      return vaultStore.addApiKeys(entries)
    }
  )

  ipcMain.handle(
    'vault:addLogin',
    (_e, entry: { service: string; username: string; password: string; url?: string; notes?: string }) =>
      vaultStore.addLogin(entry)
  )

  ipcMain.handle(
    'vault:addLogins',
    (_e, entries: Array<{ service: string; username: string; password: string; url?: string; notes?: string }>) =>
      vaultStore.addLogins(entries)
  )

  ipcMain.handle(
    'vault:addRecoveryCode',
    (_e, entry: { service: string; codes: string[]; notes?: string }) => vaultStore.addRecoveryCode(entry)
  )

  ipcMain.handle(
    'vault:addRecoveryCodesBatch',
    (_e, entries: Array<{ service: string; codes: string[]; notes?: string }>) =>
      vaultStore.addRecoveryCodesBatch(entries)
  )

  ipcMain.handle('vault:addSecureNote', (_e, entry: { title: string; content: string }) =>
    vaultStore.addSecureNote(entry)
  )

  // Soft-delete — supports the Undo action shown in the toast after a delete.
  ipcMain.handle('vault:deleteApiKey', (_e, id: string) => vaultStore.deleteApiKey(id))
  ipcMain.handle('vault:deleteApiKeysByProject', (_e, project: string) =>
    vaultStore.deleteApiKeysByProject(project)
  )
  ipcMain.handle('vault:deleteLogin', (_e, id: string) => vaultStore.deleteLogin(id))
  ipcMain.handle('vault:deleteRecoveryCode', (_e, id: string) => vaultStore.deleteRecoveryCode(id))
  ipcMain.handle('vault:deleteSecureNote', (_e, id: string) => vaultStore.deleteSecureNote(id))
  ipcMain.handle('vault:restoreApiKey', (_e, id: string) => vaultStore.restoreApiKey(id))
  ipcMain.handle('vault:restoreApiKeys', (_e, ids: string[]) => vaultStore.restoreApiKeys(ids))
  ipcMain.handle('vault:restoreLogin', (_e, id: string) => vaultStore.restoreLogin(id))
  ipcMain.handle('vault:restoreRecoveryCode', (_e, id: string) => vaultStore.restoreRecoveryCode(id))
  ipcMain.handle('vault:restoreSecureNote', (_e, id: string) => vaultStore.restoreSecureNote(id))

  ipcMain.handle('vault:revealApiKeyValue', async (_e, id: string) => {
    const ok = await requireAuth('view this API key value')
    if (!ok) return null
    await vaultStore.markApiKeysUsed([id])
    return vaultStore.getApiKeyValue(id)
  })

  ipcMain.handle('vault:revealPasswordHistory', async (_e, id: string) => {
    const ok = await requireAuth('view previous passwords')
    if (!ok) return null
    return vaultStore.getPasswordHistory(id)
  })

  ipcMain.handle('vault:setRecoveryCodeUsed', (_e, id: string, index: number, used: boolean) =>
    vaultStore.setRecoveryCodeUsed(id, index, used)
  )

  ipcMain.handle('vault:openLogin', async (_e, id: string) => {
    const url = vaultStore.listLogins().find((l) => l.id === id)?.url
    const target = url ? normalizeBookmarkUrl(url) : null
    if (!target) return false
    await shell.openExternal(target)
    return true
  })

  ipcMain.handle('vault:revealLoginPassword', async (_e, id: string) => {
    const ok = await requireAuth('view this password')
    if (!ok) return null
    return vaultStore.getLoginPassword(id)
  })

  ipcMain.handle('vault:copyApiKeyValue', async (_e, id: string) => {
    const ok = await requireAuth('copy this API key value')
    if (!ok) return false
    const value = vaultStore.getApiKeyValue(id)
    if (!value) return false
    await vaultStore.markApiKeysUsed([id])
    await copyWithAutoClear(value)
    return true
  })

  ipcMain.handle('vault:copyLoginPassword', async (_e, id: string) => {
    const ok = await requireAuth('copy this password')
    if (!ok) return false
    const password = vaultStore.getLoginPassword(id)
    if (!password) return false
    await copyWithAutoClear(password)
    return true
  })

  ipcMain.handle('vault:revealRecoveryCodes', async (_e, id: string) => {
    const ok = await requireAuth('view these recovery codes')
    if (!ok) return null
    return vaultStore.getRecoveryCodes(id)
  })

  ipcMain.handle('vault:copyRecoveryCode', async (_e, id: string, index: number) => {
    const ok = await requireAuth('copy this recovery code')
    if (!ok) return false
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return false
    const codes = vaultStore.getRecoveryCodes(id)
    if (!codes || index >= codes.length) return false
    await copyWithAutoClear(codes[index])
    await vaultStore.setRecoveryCodeUsed(id, index, true)
    return true
  })

  ipcMain.handle('vault:revealSecureNoteContent', async (_e, id: string) => {
    const ok = await requireAuth('view this note')
    if (!ok) return null
    return vaultStore.getSecureNoteContent(id)
  })

  ipcMain.handle('vault:copySecureNoteContent', async (_e, id: string) => {
    const ok = await requireAuth('copy this note')
    if (!ok) return false
    const content = vaultStore.getSecureNoteContent(id)
    if (content === null) return false
    await copyWithAutoClear(content)
    return true
  })

  // --- Bookmarks ---
  ipcMain.handle('vault:listBookmarks', () => vaultStore.listBookmarks())

  ipcMain.handle('vault:addBookmark', async (_e, entry: { title: string; url: string; folder?: string }) => {
    const url = normalizeBookmarkUrl(entry.url)
    if (!url) throw new Error('Enter a valid link')
    const summary = await vaultStore.addBookmark({
      title: entry.title.trim() || url,
      url,
      folder: entry.folder?.trim() || undefined
    })
    // The URL was just typed/pasted by the user themselves — enriching it right
    // away isn't a new "reveal", so this doesn't need its own auth prompt.
    queuePreviewFetch(summary.id, url, summary.title)
    return summary
  })

  ipcMain.handle('vault:deleteBookmark', (_e, id: string) => vaultStore.deleteBookmark(id))
  ipcMain.handle('vault:restoreBookmark', (_e, id: string) => vaultStore.restoreBookmark(id))

  ipcMain.handle('vault:revealBookmarkUrl', async (_e, id: string) => {
    const ok = await requireAuth('view this bookmark')
    if (!ok) return null
    return vaultStore.getBookmark(id)
  })

  ipcMain.handle('vault:copyBookmarkUrl', async (_e, id: string) => {
    const ok = await requireAuth('copy this link')
    if (!ok) return false
    const b = vaultStore.getBookmark(id)
    if (!b) return false
    await copyWithAutoClear(b.url)
    return true
  })

  ipcMain.handle('vault:openBookmark', async (_e, id: string) => {
    const ok = await requireAuth('open this bookmark')
    if (!ok) return false
    const b = vaultStore.getBookmark(id)
    if (!b || !/^https?:\/\//i.test(b.url)) return false
    await shell.openExternal(b.url)
    await vaultStore.recordBookmarkVisit(id)
    return true
  })

  ipcMain.handle(
    'vault:openBookmarkIncognito',
    async (_e, id: string): Promise<{ ok: boolean; reason?: 'auth' | 'no-browser' }> => {
      const ok = await requireAuth('open this bookmark privately')
      if (!ok) return { ok: false, reason: 'auth' }
      const b = vaultStore.getBookmark(id)
      if (!b || !/^https?:\/\//i.test(b.url)) return { ok: false, reason: 'no-browser' }
      const opened = await openUrlIncognito(b.url)
      if (!opened) return { ok: false, reason: 'no-browser' }
      await vaultStore.recordBookmarkVisit(id)
      return { ok: true }
    }
  )

  ipcMain.handle('vault:fetchBookmarkPreview', async (_e, id: string) => {
    const ok = await requireAuth('fetch a preview of this link')
    if (!ok) return null
    const b = vaultStore.getBookmark(id)
    if (!b) return null
    const { preview, status } = await fetchLinkPreview(b.url, b.title)
    // Record the attempt either way so a page with no metadata isn't silently
    // re-tried forever; the renderer tells "nothing found" apart from "fetched".
    return vaultStore.saveBookmarkPreview(id, preview ?? {}, status)
  })

  ipcMain.handle('vault:captureBookmarkPreviewInteractive', async (_e, id: string) => {
    const ok = await requireAuth('capture a preview of this link')
    if (!ok) return null
    const b = vaultStore.getBookmark(id)
    if (!b) return null
    const preview = await captureInteractivePreview(b.url)
    if (!preview) return { cancelled: true as const }
    return { cancelled: false as const, bookmark: await vaultStore.saveBookmarkPreview(id, preview, 'ok') }
  })

  ipcMain.handle('vault:fetchMissingBookmarkPreviews', async () => {
    const ok = await requireAuth('fetch previews for your bookmarks')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    const missing = vaultStore.listBookmarksMissingPreview()
    queuePreviewFetches(missing)
    return { success: true as const, queued: missing.length }
  })

  ipcMain.handle('vault:refetchAllBookmarkPreviews', async (_e, ids?: unknown) => {
    const ok = await requireAuth('fetch previews for your bookmarks')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    const all = vaultStore.listAllBookmarksForLinkCheck()
    const items = Array.isArray(ids)
      ? all.filter((b) => ids.includes(b.id))
      : all
    // Replace stored thumbnails when a new image is found — this is an explicit refresh,
    // not the missing-preview backfill or a dead-link check.
    queuePreviewFetches(items, true)
    return { success: true as const, queued: items.length }
  })

  ipcMain.handle('vault:collectXThumbnails', async (_e, ids?: unknown) => {
    const ok = await requireAuth('collect thumbnails for your X bookmarks')
    if (!ok) return { success: false as const, error: 'Touch ID failed or was cancelled' }
    // Without a selection, skip posts that already have a real still: X profile pictures
    // are small squares. This also lets a stopped run carry on where it left off.
    const needsImage = new Set(
      vaultStore
        .listBookmarks()
        .filter((b) => {
          // Posts already flagged dead are revisited, so the signed-in window can confirm them.
          if (!b.previewImage || b.linkStatus === 'dead') return true
          const { width, height } = nativeImage.createFromDataURL(b.previewImage).getSize()
          return width > 0 && width === height && width <= 400
        })
        .map((b) => b.id)
    )
    const items = vaultStore
      .listAllBookmarksForLinkCheck()
      .filter((b) => xPostId(b.url) && (Array.isArray(ids) ? ids.includes(b.id) : needsImage.has(b.id)))
    if (items.length === 0) return { success: true as const, saved: 0, removed: [], total: 0 }
    const result = await collectXThumbnails(
      items,
      async (id, image) => {
        await vaultStore.saveBookmarkPreview(id, { image })
        scheduleBroadcast()
      },
      async (id) => {
        // Soft delete: recoverable from Trash for 30 days.
        await vaultStore.deleteBookmark(id)
        scheduleBroadcast()
      }
    )
    if (!result) return { success: false as const, error: 'The X window is already open' }
    return { success: true as const, ...result }
  })

  ipcMain.handle('vault:signOutOfX', async () => {
    const ok = await requireAuth('sign out of your saved X session')
    if (!ok) return { success: false as const, error: 'Touch ID failed or was cancelled' }
    await signOutOfX()
    return { success: true as const }
  })

  ipcMain.handle('vault:checkDeadLinks', async () => {
    const ok = await requireAuth('check your bookmarks for dead links')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    const all = vaultStore.listAllBookmarksForLinkCheck()
    queuePreviewFetches(all)
    return { success: true as const, queued: all.length }
  })

  ipcMain.handle('vault:listSensitiveFolders', () => vaultStore.listSensitiveFolders())

  ipcMain.handle('vault:setFolderSensitive', async (_e, folder: string, sensitive: boolean) => {
    if (typeof folder !== 'string' || !folder.trim()) return { success: false as const, error: 'No folder' }
    await vaultStore.setFolderSensitive(folder, sensitive)
    return { success: true as const }
  })

  ipcMain.handle('vault:setBookmarkSensitive', (_e, id: string, sensitive: boolean) =>
    vaultStore.setBookmarkSensitive(id, sensitive)
  )

  ipcMain.handle('vault:setBookmarkFolder', (_e, id: string, folder: string | undefined) =>
    vaultStore.setBookmarkFolder(id, folder?.trim() || undefined)
  )

  ipcMain.handle('vault:renameBookmarkFolder', async (_e, oldName: string, newName: string) => {
    const trimmed = newName?.trim()
    if (!oldName || !trimmed) return { success: false as const, error: 'Enter a folder name' }
    const count = await vaultStore.renameBookmarkFolder(oldName, trimmed)
    return { success: true as const, count }
  })

  ipcMain.handle(
    'vault:updateBookmark',
    async (_e, id: string, patch: { title: string; url: string; folder?: string }) => {
      const ok = await requireAuth('edit this bookmark')
      if (!ok) return null
      const url = normalizeBookmarkUrl(patch.url)
      if (!url) return null
      return vaultStore.updateBookmark(id, {
        title: patch.title.trim() || url,
        url,
        folder: patch.folder?.trim() || undefined
      })
    }
  )

  /** Read-only scan of installed browsers' bookmarks; nothing is saved until the user picks. */
  ipcMain.handle('vault:scanBrowserBookmarks', async () => {
    const { bookmarks, permissionDenied } = await scanBrowserBookmarks()
    return {
      bookmarks: bookmarks
        .filter((b) => /^https?:\/\//i.test(b.url))
        .map((b) => ({ ...b, alreadyAdded: vaultStore.hasBookmarkUrl(b.url) })),
      permissionDenied
    }
  })

  ipcMain.handle(
    'vault:importBookmarks',
    async (_e, entries: Array<{ title: string; url: string; folder?: string }>) => {
      const clean = entries
        .map((e) => ({ title: e.title, url: normalizeBookmarkUrl(e.url), folder: e.folder || undefined }))
        .filter((e): e is { title: string; url: string; folder: string | undefined } => !!e.url)
      const result = await vaultStore.addBookmarksBatch(clean)
      queuePreviewFetches(result.addedItems)
      return { added: result.added, skipped: result.skipped }
    }
  )

  ipcMain.handle('vault:copyToClipboard', async (_e, value: string) => {
    await copyWithAutoClear(value)
    return true
  })

  ipcMain.handle('vault:pickFolder', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
      title: 'Choose a folder to scan for .env files'
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('vault:scanFolder', async (_e, folderPath: string) => scanForEnvFiles(folderPath))
  ipcMain.handle('vault:scanForLeaks', async (_e, folderPath: string) => {
    const ok = await requireAuth('scan for leaked secrets')
    if (!ok) return null
    return findLeaks(folderPath, vaultStore.getApiKeySecrets())
  })
  ipcMain.handle('vault:scanFolderForRecoveryCodes', async (_e, folderPath: string) =>
    scanForRecoveryCodes(folderPath)
  )

  ipcMain.handle('vault:pickRecoveryCodesFile', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [
        { name: 'Text/CSV/PDF', extensions: ['txt', 'csv', 'md', 'pdf'] },
        { name: 'All files', extensions: ['*'] }
      ],
      title: 'Choose a recovery/backup codes file'
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('vault:parseRecoveryCodesFile', async (_e, filePath: string) => {
    try {
      const parsed = await parseRecoveryCodesFile(filePath)
      return { success: true as const, ...parsed }
    } catch (err) {
      return {
        success: false as const,
        error: err instanceof Error ? err.message : 'Could not read that file.'
      }
    }
  })

  ipcMain.handle('vault:pickCsvFile', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv'] }],
      title: 'Choose an exported passwords CSV file'
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    const picked = result.filePaths[0]
    allowDeleteOfPickedFile(picked)
    return picked
  })

  ipcMain.handle('vault:parseLoginsCsv', async (_e, filePath: string) => parseLoginsCsvFile(filePath))

  // Only files previously returned by pickCsvFile may be deleted (one-shot allowlist).
  ipcMain.handle('vault:deleteFile', async (_e, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return false
    const allowed = takeDeletableImportPath(filePath)
    if (!allowed) return false
    try {
      await unlink(allowed)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('vault:exportLoginsCsv', async (_e, ids: string[]) => {
    const ok = await requireAuth('export these passwords')
    if (!ok) return { success: false as const }

    const logins = vaultStore.getLoginsByIds(ids)
    if (logins.length === 0) return { success: false as const }

    const win = BrowserWindow.getFocusedWindow()
    const options: Electron.SaveDialogOptions = {
      title: 'Save exported passwords',
      defaultPath: 'Vaultic Passwords.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { success: false as const }

    await writeFile(result.filePath, loginsToCsv(logins), 'utf8')
    return { success: true as const, filePath: result.filePath }
  })

  // Local-only: computes strength/reuse from plaintext passwords in this
  // process, but only ever returns the derived labels — never the passwords.
  ipcMain.handle('vault:analyzePasswords', () => analyzeLogins(vaultStore.getLoginsForLocalAnalysis()))

  // Local-only: cryptographically random, no AI involved.
  ipcMain.handle('vault:generateStrongPassword', (_e, length?: number) => {
    const { passwordStyle, passwordLength } = readSettings()
    return passwordStyle === 'words' ? generatePassphrase() : generateStrongPassword(length ?? passwordLength)
  })

  ipcMain.handle('vault:checkAiCliAvailable', () => detectAvailableCli())

  // Sends ONLY {id, service, url} to the local CLI — never usernames, passwords, or notes.
  ipcMain.handle('vault:suggestLabelsWithAi', async () => {
    const items = vaultStore.getLoginsMetadata()
    if (items.length === 0) return { success: false as const, error: 'No logins to suggest labels for.' }
    try {
      const existingLabelNames = vaultStore.listLabels().map((l) => l.name)
      const { suggestions, cli, failedCount } = await suggestLabelsWithAi(items, existingLabelNames)
      // Persist immediately (creating any new labels needed) so suggestions survive without recomputation.
      await vaultStore.applySuggestedLabels(
        Object.entries(suggestions).map(([loginId, labelNames]) => ({ loginId, labelNames }))
      )
      return { success: true as const, suggestions, cli, failedCount }
    } catch (err) {
      return { success: false as const, error: err instanceof Error ? err.message : 'AI label suggestion failed.' }
    }
  })

  ipcMain.handle('vault:setLoginFavorite', (_e, id: string, favorite: boolean) =>
    vaultStore.setLoginFavorite(id, favorite)
  )

  ipcMain.handle('vault:listLabels', () => vaultStore.listLabels())
  ipcMain.handle('vault:addLabel', (_e, name: string, color?: string) => vaultStore.addLabel(name, color))
  ipcMain.handle('vault:updateLabel', (_e, id: string, patch: { name: string; color: string }) =>
    vaultStore.updateLabel(id, patch)
  )
  ipcMain.handle('vault:deleteLabel', (_e, id: string) => vaultStore.deleteLabel(id))
  ipcMain.handle('vault:toggleLoginLabel', (_e, loginId: string, labelId: string) =>
    vaultStore.toggleLoginLabel(loginId, labelId)
  )

  ipcMain.handle('vault:updateLoginPassword', async (_e, id: string, newPassword: string) => {
    const ok = await requireAuth('replace this password')
    if (!ok) return false
    await vaultStore.updateLoginPassword(id, newPassword)
    return true
  })

  ipcMain.handle(
    'vault:updateApiKey',
    async (
      _e,
      id: string,
      patch: { project: string; name: string; value: string; notes?: string; expiresAt?: number }
    ) => {
      const ok = await requireAuth('edit this API key')
      if (!ok) return null
      return vaultStore.updateApiKey(id, patch)
    }
  )

  ipcMain.handle(
    'vault:updateLogin',
    async (
      _e,
      id: string,
      patch: {
        service: string
        username: string
        password: string
        url?: string
        notes?: string
        totpSecret?: string | null
      }
    ) => {
      const ok = await requireAuth('edit this login')
      if (!ok) return null
      return vaultStore.updateLogin(id, patch)
    }
  )

  ipcMain.handle(
    'vault:updateRecoveryCode',
    async (_e, id: string, patch: { service: string; codes: string[]; notes?: string }) => {
      const ok = await requireAuth('edit these recovery codes')
      if (!ok) return null
      return vaultStore.updateRecoveryCode(id, patch)
    }
  )

  ipcMain.handle('vault:updateSecureNote', async (_e, id: string, patch: { title: string; content: string }) => {
    const ok = await requireAuth('edit this note')
    if (!ok) return null
    return vaultStore.updateSecureNote(id, patch)
  })

  ipcMain.handle('vault:getSettings', () => readSettings())
  ipcMain.handle('vault:setSettings', (_e, settings: AppSettings) => {
    writeSettings(settings)
    return true
  })

  // Emergency recovery access — a second, independent way to unlock the vault
  // (separate passphrase, separate keyslot) in case the master password is lost.
  ipcMain.handle('vault:hasRecovery', () => vaultStore.hasRecovery())

  ipcMain.handle('vault:setupRecovery', async (_e, passphrase: string) => {
    const ok = await requireAuth('set up emergency recovery access')
    if (!ok) return false
    await vaultStore.setupRecovery(passphrase)
    return true
  })

  ipcMain.handle('vault:clearRecovery', async () => {
    const ok = await requireAuth('turn off emergency recovery access')
    if (!ok) return false
    await vaultStore.clearRecovery()
    return true
  })

  ipcMain.handle('vault:exportRecoveryKit', async () => {
    const ok = await requireAuth('view your recovery kit')
    if (!ok) return null
    return vaultStore.exportRecoveryKit()
  })

  ipcMain.handle('vault:unlockWithRecovery', async (_e, passphrase: string) => {
    try {
      await vaultStore.unlockWithRecovery(passphrase)
      const key = vaultStore.getRawKey()
      if (key) await cacheKey(key)
      return true
    } catch {
      return false
    }
  })

  // Best-effort local automation, not a secret — never gated.
  ipcMain.handle('vault:getFrontmostChromeTabUrl', () => getFrontmostChromeTabUrl())
  ipcMain.handle('vault:getFrontmostBrowserTabUrl', () => getFrontmostBrowserTabUrl())

  ipcMain.handle('vault:getTotpCode', async (_e, id: string) => {
    const ok = await requireAuth('view this one-time code')
    if (!ok) return null
    try {
      return vaultStore.getTotpCode(id)
    } catch {
      return null
    }
  })

  ipcMain.handle('vault:copyTotpCode', async (_e, id: string) => {
    const ok = await requireAuth('copy this one-time code')
    if (!ok) return false
    try {
      const result = vaultStore.getTotpCode(id)
      if (!result) return false
      await copyWithAutoClear(result.code)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('vault:revealTotpSecret', async (_e, id: string) => {
    const ok = await requireAuth('view this authenticator secret')
    if (!ok) return null
    return vaultStore.getTotpSecret(id)
  })

  ipcMain.handle('vault:listTrash', () => vaultStore.listTrash())
  ipcMain.handle('vault:restoreTrashItem', (_e, kind: TrashKind, id: string) =>
    vaultStore.restoreTrashItem(kind, id)
  )
  ipcMain.handle('vault:permanentlyDeleteTrashItem', async (_e, kind: TrashKind, id: string) => {
    const ok = await requireAuth('permanently delete this item')
    if (!ok) return false
    await vaultStore.permanentlyDeleteTrashItem(kind, id)
    return true
  })
  ipcMain.handle('vault:emptyTrash', async () => {
    const ok = await requireAuth('empty the trash')
    if (!ok) return -1
    return vaultStore.emptyTrash()
  })

  ipcMain.handle('vault:getStorageInfo', () => vaultStore.getStorageInfo())

  ipcMain.handle('vault:backupVault', async () => {
    const ok = await requireAuth('back up your vault')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }

    const win = BrowserWindow.getFocusedWindow()
    const stamp = new Date().toISOString().slice(0, 10)
    const options: Electron.SaveDialogOptions = {
      title: 'Back up Vaultic vault',
      defaultPath: `Vaultic-backup-${stamp}.enc`,
      filters: [{ name: 'Vaultic vault', extensions: ['enc'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { success: false as const, error: 'Cancelled' }

    try {
      const paths = await vaultStore.backupVault(result.filePath)
      return { success: true as const, ...paths }
    } catch (err) {
      return { success: false as const, error: err instanceof Error ? err.message : 'Backup failed' }
    }
  })

  ipcMain.handle('vault:pickVaultBackup', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a Vaultic backup',
      defaultPath: backupsDir(),
      properties: ['openFile'],
      filters: [{ name: 'Vaultic vault', extensions: ['enc'] }]
    }
    const pick = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (pick.canceled || pick.filePaths.length === 0) return null
    return pick.filePaths[0]
  })

  ipcMain.handle('vault:restoreVault', async (_e, sourcePath: string, masterPassword: string) => {
    const ok = await requireAuth('restore a vault backup')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    if (typeof sourcePath !== 'string' || typeof masterPassword !== 'string') {
      return { success: false as const, error: 'Invalid restore request' }
    }

    try {
      await vaultStore.restoreVaultFromBackup(sourcePath, masterPassword)
      await clearCachedKey()
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('vault:autoLocked')
      }
      return { success: true as const }
    } catch (err) {
      return {
        success: false as const,
        error: err instanceof Error ? err.message : 'Restore failed — wrong password or corrupt file'
      }
    }
  })

  ipcMain.handle('vault:cloudSyncStatus', () => getCloudSyncStatus())

  ipcMain.handle('vault:cloudSyncPush', async () => {
    const ok = await requireAuth('sync your vault to the cloud')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    try {
      const blobs = await vaultStore.getBackupBlobs()
      if (!blobs) return { success: false as const, error: 'No vault file to sync yet' }
      const result = await pushVaultToCloud(blobs.vaultJson, blobs.recoveryJson)
      return result.ok ? { success: true as const } : { success: false as const, error: result.error }
    } catch (err) {
      return { success: false as const, error: err instanceof Error ? err.message : 'Sync failed' }
    }
  })

  ipcMain.handle('vault:cloudSyncPull', async (_e, masterPassword: string) => {
    const ok = await requireAuth('restore your vault from the cloud')
    if (!ok) return { success: false as const, error: 'Authentication cancelled' }
    if (typeof masterPassword !== 'string') return { success: false as const, error: 'Invalid restore request' }

    try {
      const pulled = await pullVaultFromCloud()
      if (!pulled.ok) return { success: false as const, error: pulled.error }
      await vaultStore.restoreVaultFromBlobs(pulled.vaultJson, pulled.recoveryJson, masterPassword)
      await clearCachedKey()
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('vault:autoLocked')
      }
      return { success: true as const, updatedAt: pulled.updatedAt }
    } catch (err) {
      return {
        success: false as const,
        error: err instanceof Error ? err.message : 'Restore failed — wrong password or corrupt cloud data'
      }
    }
  })

  ipcMain.handle(
    'vault:changeMasterPassword',
    async (_e, currentPassword: string, newPassword: string, recoveryPassphrase?: string | null) => {
      const ok = await requireAuth('change your master password')
      if (!ok) return { success: false as const, error: 'Authentication cancelled' }
      try {
        const result = await vaultStore.changeMasterPassword(
          currentPassword,
          newPassword,
          recoveryPassphrase
        )
        const key = vaultStore.getRawKey()
        if (key) await cacheKey(key)
        return { success: true as const, recoveryCleared: result.recoveryCleared }
      } catch (err) {
        return {
          success: false as const,
          error: err instanceof Error ? err.message : 'Could not change password'
        }
      }
    }
  )

  ipcMain.handle('vault:getAppInfo', () => ({
    name: app.getName(),
    version: app.getVersion()
  }))

  ipcMain.handle('vault:checkForUpdates', () => {
    const version = app.getVersion()
    return {
      status: 'manual' as const,
      version,
      message: `You're running Vaultic ${version}. Updates are installed manually via a new build — no auto-updater is configured yet.`
    }
  })

  ipcMain.handle('vault:getBridgeInfo', () => getBridgeInfo())
  ipcMain.handle('vault:getLaunchAtLogin', () => app.getLoginItemSettings().openAtLogin)
  ipcMain.handle('vault:setLaunchAtLogin', (_e, openAtLogin: boolean) => {
    app.setLoginItemSettings({ openAtLogin })
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.handle('vault:getNativeHostInfo', () => getNativeHostInstallInfo())
  ipcMain.handle('vault:installNativeHost', () => installNativeMessagingHost())
  ipcMain.handle('vault:openExtensionFolder', async () => {
    const candidates = [
      join(app.getAppPath(), 'extension'),
      join(process.resourcesPath, 'extension'),
      join(__dirname, '../../../extension')
    ]
    const { existsSync } = await import('fs')
    const folder = candidates.find((c) => existsSync(c))
    if (!folder) return { ok: false as const, error: 'Extension folder not found' }
    shell.showItemInFolder(folder)
    return { ok: true as const, path: folder }
  })
}
