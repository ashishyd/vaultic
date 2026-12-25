import { contextBridge, ipcRenderer } from 'electron'
import type { VaultAPI } from './api-types'

const vaultAPI: VaultAPI = {
  hasVault: () => ipcRenderer.invoke('vault:hasVault'),
  isUnlocked: () => ipcRenderer.invoke('vault:isUnlocked'),
  create: (masterPassword) => ipcRenderer.invoke('vault:create', masterPassword),
  unlock: (masterPassword) => ipcRenderer.invoke('vault:unlock', masterPassword),
  canUseBiometrics: () => ipcRenderer.invoke('vault:canUseBiometrics'),
  hasCachedKey: () => ipcRenderer.invoke('vault:hasCachedKey'),
  clearCachedKey: () => ipcRenderer.invoke('vault:clearCachedKey'),
  unlockWithBiometrics: () => ipcRenderer.invoke('vault:unlockWithBiometrics'),
  lock: () => ipcRenderer.invoke('vault:lock'),

  confirmMasterPassword: (requestId, password) =>
    ipcRenderer.invoke('vault:confirmMasterPassword', requestId, password),
  onNeedMasterPassword: (callback) => {
    const listener = (_event: unknown, request: { requestId: string; reason: string }): void =>
      callback(request)
    ipcRenderer.on('vault:needMasterPassword', listener)
    return () => ipcRenderer.removeListener('vault:needMasterPassword', listener)
  },

  listApiKeys: () => ipcRenderer.invoke('vault:listApiKeys'),
  listLogins: () => ipcRenderer.invoke('vault:listLogins'),
  listRecoveryCodes: () => ipcRenderer.invoke('vault:listRecoveryCodes'),
  listSecureNotes: () => ipcRenderer.invoke('vault:listSecureNotes'),
  listBookmarks: () => ipcRenderer.invoke('vault:listBookmarks'),
  addBookmark: (entry) => ipcRenderer.invoke('vault:addBookmark', entry),
  deleteBookmark: (id) => ipcRenderer.invoke('vault:deleteBookmark', id),
  restoreBookmark: (id) => ipcRenderer.invoke('vault:restoreBookmark', id),
  revealBookmarkUrl: (id) => ipcRenderer.invoke('vault:revealBookmarkUrl', id),
  copyBookmarkUrl: (id) => ipcRenderer.invoke('vault:copyBookmarkUrl', id),
  openBookmark: (id) => ipcRenderer.invoke('vault:openBookmark', id),
  openBookmarkIncognito: (id) => ipcRenderer.invoke('vault:openBookmarkIncognito', id),
  fetchBookmarkPreview: (id) => ipcRenderer.invoke('vault:fetchBookmarkPreview', id),
  fetchMissingBookmarkPreviews: () => ipcRenderer.invoke('vault:fetchMissingBookmarkPreviews'),
  refetchAllBookmarkPreviews: (ids) => ipcRenderer.invoke('vault:refetchAllBookmarkPreviews', ids),
  collectXThumbnails: (ids) => ipcRenderer.invoke('vault:collectXThumbnails', ids),
  signOutOfX: () => ipcRenderer.invoke('vault:signOutOfX'),
  checkDeadLinks: () => ipcRenderer.invoke('vault:checkDeadLinks'),
  listSensitiveFolders: () => ipcRenderer.invoke('vault:listSensitiveFolders'),
  setFolderSensitive: (folder, sensitive) => ipcRenderer.invoke('vault:setFolderSensitive', folder, sensitive),
  setBookmarkSensitive: (id, sensitive) => ipcRenderer.invoke('vault:setBookmarkSensitive', id, sensitive),
  setBookmarkFolder: (id, folder) => ipcRenderer.invoke('vault:setBookmarkFolder', id, folder),
  captureBookmarkPreviewInteractive: (id) => ipcRenderer.invoke('vault:captureBookmarkPreviewInteractive', id),
  renameBookmarkFolder: (oldName, newName) => ipcRenderer.invoke('vault:renameBookmarkFolder', oldName, newName),
  updateBookmark: (id, patch) => ipcRenderer.invoke('vault:updateBookmark', id, patch),
  scanBrowserBookmarks: () => ipcRenderer.invoke('vault:scanBrowserBookmarks'),
  importBookmarks: (entries) => ipcRenderer.invoke('vault:importBookmarks', entries),

  addApiKey: (entry) => ipcRenderer.invoke('vault:addApiKey', entry),
  addApiKeys: (entries) => ipcRenderer.invoke('vault:addApiKeys', entries),
  addLogin: (entry) => ipcRenderer.invoke('vault:addLogin', entry),
  addLogins: (entries) => ipcRenderer.invoke('vault:addLogins', entries),
  addRecoveryCode: (entry) => ipcRenderer.invoke('vault:addRecoveryCode', entry),
  addRecoveryCodesBatch: (entries) => ipcRenderer.invoke('vault:addRecoveryCodesBatch', entries),
  addSecureNote: (entry) => ipcRenderer.invoke('vault:addSecureNote', entry),

  deleteApiKey: (id) => ipcRenderer.invoke('vault:deleteApiKey', id),
  deleteApiKeysByProject: (project) => ipcRenderer.invoke('vault:deleteApiKeysByProject', project),
  deleteLogin: (id) => ipcRenderer.invoke('vault:deleteLogin', id),
  deleteRecoveryCode: (id) => ipcRenderer.invoke('vault:deleteRecoveryCode', id),
  deleteSecureNote: (id) => ipcRenderer.invoke('vault:deleteSecureNote', id),
  restoreApiKey: (id) => ipcRenderer.invoke('vault:restoreApiKey', id),
  restoreApiKeys: (ids) => ipcRenderer.invoke('vault:restoreApiKeys', ids),
  restoreLogin: (id) => ipcRenderer.invoke('vault:restoreLogin', id),
  restoreRecoveryCode: (id) => ipcRenderer.invoke('vault:restoreRecoveryCode', id),
  restoreSecureNote: (id) => ipcRenderer.invoke('vault:restoreSecureNote', id),

  revealApiKeyValue: (id) => ipcRenderer.invoke('vault:revealApiKeyValue', id),
  revealPasswordHistory: (id) => ipcRenderer.invoke('vault:revealPasswordHistory', id),
  setRecoveryCodeUsed: (id, index, used) => ipcRenderer.invoke('vault:setRecoveryCodeUsed', id, index, used),
  openLogin: (id) => ipcRenderer.invoke('vault:openLogin', id),
  revealLoginPassword: (id) => ipcRenderer.invoke('vault:revealLoginPassword', id),
  revealRecoveryCodes: (id) => ipcRenderer.invoke('vault:revealRecoveryCodes', id),
  revealSecureNoteContent: (id) => ipcRenderer.invoke('vault:revealSecureNoteContent', id),
  copyApiKeyValue: (id) => ipcRenderer.invoke('vault:copyApiKeyValue', id),
  copyLoginPassword: (id) => ipcRenderer.invoke('vault:copyLoginPassword', id),
  copyRecoveryCode: (id, index) => ipcRenderer.invoke('vault:copyRecoveryCode', id, index),
  copySecureNoteContent: (id) => ipcRenderer.invoke('vault:copySecureNoteContent', id),
  exportLoginsCsv: (ids) => ipcRenderer.invoke('vault:exportLoginsCsv', ids),

  copyToClipboard: (value) => ipcRenderer.invoke('vault:copyToClipboard', value),

  pickFolder: () => ipcRenderer.invoke('vault:pickFolder'),
  scanFolder: (folderPath) => ipcRenderer.invoke('vault:scanFolder', folderPath),
  scanForLeaks: (folderPath) => ipcRenderer.invoke('vault:scanForLeaks', folderPath),
  scanFolderForRecoveryCodes: (folderPath) =>
    ipcRenderer.invoke('vault:scanFolderForRecoveryCodes', folderPath),

  pickRecoveryCodesFile: () => ipcRenderer.invoke('vault:pickRecoveryCodesFile'),
  parseRecoveryCodesFile: (filePath) => ipcRenderer.invoke('vault:parseRecoveryCodesFile', filePath),

  pickCsvFile: () => ipcRenderer.invoke('vault:pickCsvFile'),
  parseLoginsCsv: (filePath) => ipcRenderer.invoke('vault:parseLoginsCsv', filePath),
  deleteFile: (filePath) => ipcRenderer.invoke('vault:deleteFile', filePath),

  analyzePasswords: () => ipcRenderer.invoke('vault:analyzePasswords'),
  generateStrongPassword: (length) => ipcRenderer.invoke('vault:generateStrongPassword', length),

  checkAiCliAvailable: () => ipcRenderer.invoke('vault:checkAiCliAvailable'),
  suggestLabelsWithAi: () => ipcRenderer.invoke('vault:suggestLabelsWithAi'),

  updateLoginPassword: (id, newPassword) => ipcRenderer.invoke('vault:updateLoginPassword', id, newPassword),
  updateApiKey: (id, patch) => ipcRenderer.invoke('vault:updateApiKey', id, patch),
  updateLogin: (id, patch) => ipcRenderer.invoke('vault:updateLogin', id, patch),
  updateRecoveryCode: (id, patch) => ipcRenderer.invoke('vault:updateRecoveryCode', id, patch),
  updateSecureNote: (id, patch) => ipcRenderer.invoke('vault:updateSecureNote', id, patch),

  setLoginFavorite: (id, favorite) => ipcRenderer.invoke('vault:setLoginFavorite', id, favorite),

  getTotpCode: (id) => ipcRenderer.invoke('vault:getTotpCode', id),
  copyTotpCode: (id) => ipcRenderer.invoke('vault:copyTotpCode', id),
  revealTotpSecret: (id) => ipcRenderer.invoke('vault:revealTotpSecret', id),

  listTrash: () => ipcRenderer.invoke('vault:listTrash'),
  restoreTrashItem: (kind, id) => ipcRenderer.invoke('vault:restoreTrashItem', kind, id),
  permanentlyDeleteTrashItem: (kind, id) => ipcRenderer.invoke('vault:permanentlyDeleteTrashItem', kind, id),
  emptyTrash: () => ipcRenderer.invoke('vault:emptyTrash'),

  getStorageInfo: () => ipcRenderer.invoke('vault:getStorageInfo'),
  backupVault: () => ipcRenderer.invoke('vault:backupVault'),
  pickVaultBackup: () => ipcRenderer.invoke('vault:pickVaultBackup'),
  restoreVault: (sourcePath, masterPassword) =>
    ipcRenderer.invoke('vault:restoreVault', sourcePath, masterPassword),
  cloudSyncStatus: () => ipcRenderer.invoke('vault:cloudSyncStatus'),
  cloudSyncPush: () => ipcRenderer.invoke('vault:cloudSyncPush'),
  cloudSyncPull: (masterPassword) => ipcRenderer.invoke('vault:cloudSyncPull', masterPassword),
  changeMasterPassword: (currentPassword, newPassword, recoveryPassphrase) =>
    ipcRenderer.invoke('vault:changeMasterPassword', currentPassword, newPassword, recoveryPassphrase),

  getAppInfo: () => ipcRenderer.invoke('vault:getAppInfo'),
  checkForUpdates: () => ipcRenderer.invoke('vault:checkForUpdates'),

  getBridgeInfo: () => ipcRenderer.invoke('vault:getBridgeInfo'),
  getLaunchAtLogin: () => ipcRenderer.invoke('vault:getLaunchAtLogin'),
  setLaunchAtLogin: (openAtLogin) => ipcRenderer.invoke('vault:setLaunchAtLogin', openAtLogin),
  getNativeHostInfo: () => ipcRenderer.invoke('vault:getNativeHostInfo'),
  installNativeHost: () => ipcRenderer.invoke('vault:installNativeHost'),
  openExtensionFolder: () => ipcRenderer.invoke('vault:openExtensionFolder'),

  listLabels: () => ipcRenderer.invoke('vault:listLabels'),
  addLabel: (name, color) => ipcRenderer.invoke('vault:addLabel', name, color),
  updateLabel: (id, patch) => ipcRenderer.invoke('vault:updateLabel', id, patch),
  deleteLabel: (id) => ipcRenderer.invoke('vault:deleteLabel', id),
  toggleLoginLabel: (loginId, labelId) => ipcRenderer.invoke('vault:toggleLoginLabel', loginId, labelId),

  getSettings: () => ipcRenderer.invoke('vault:getSettings'),
  setSettings: (settings) => ipcRenderer.invoke('vault:setSettings', settings),

  onAutoLocked: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('vault:autoLocked', listener)
    return () => ipcRenderer.removeListener('vault:autoLocked', listener)
  },

  onBookmarksUpdated: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('vault:bookmarksUpdated', listener)
    return () => ipcRenderer.removeListener('vault:bookmarksUpdated', listener)
  },
  onPreviewsSettled: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('vault:previewsSettled', listener)
    return () => ipcRenderer.removeListener('vault:previewsSettled', listener)
  },

  hasRecovery: () => ipcRenderer.invoke('vault:hasRecovery'),
  setupRecovery: (passphrase) => ipcRenderer.invoke('vault:setupRecovery', passphrase),
  clearRecovery: () => ipcRenderer.invoke('vault:clearRecovery'),
  exportRecoveryKit: () => ipcRenderer.invoke('vault:exportRecoveryKit'),
  unlockWithRecovery: (passphrase) => ipcRenderer.invoke('vault:unlockWithRecovery', passphrase),

  getFrontmostChromeTabUrl: () => ipcRenderer.invoke('vault:getFrontmostChromeTabUrl'),
  getFrontmostBrowserTabUrl: () => ipcRenderer.invoke('vault:getFrontmostBrowserTabUrl')
}

contextBridge.exposeInMainWorld('vaultAPI', vaultAPI)
