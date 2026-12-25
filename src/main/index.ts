import { app, shell, BrowserWindow, powerMonitor } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { ensureEnvLoaded } from './vault/env'
import { registerVaultIpcHandlers } from './vault/ipc-handlers'
import { vaultStore } from './vault/vault-store'
import { readSettings } from './vault/settings'
import { setupTrayAndHotkey } from './tray'
import { startBrowserBridge } from './vault/browser-bridge'
import { installNativeMessagingHost } from './vault/native-host-install'
import { setPromptWindowOpener } from './vault/require-auth'
import { isXRunActive } from './vault/x-thumbnails'
import { clearCopiedSecret, hasCopiedSecret } from './vault/clipboard'

const IDLE_CHECK_INTERVAL_MS = 10_000

function startAutoLockWatcher(): void {
  setInterval(() => {
    const { autoLockMinutes } = readSettings()
    if (autoLockMinutes <= 0) return
    if (!vaultStore.isUnlocked) return
    // A long X thumbnail run needs the vault to save into. Screen lock and sleep below still lock.
    if (isXRunActive()) return

    const idleSeconds = powerMonitor.getSystemIdleTime()
    if (idleSeconds >= autoLockMinutes * 60) {
      lockAndNotify()
    }
  }, IDLE_CHECK_INTERVAL_MS)
  // Sleep and screen lock lock the vault even when idle auto-lock is off.
  powerMonitor.on('lock-screen', lockAndNotify)
  powerMonitor.on('suspend', lockAndNotify)
}

function lockAndNotify(): void {
  if (!vaultStore.isUnlocked) return
  vaultStore.lock()
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('vault:autoLocked')
  }
}

let main: BrowserWindow | null = null

function openPromptWindow(): Promise<BrowserWindow> {
  if (main && !main.isDestroyed()) return Promise.resolve(main)
  const win = createWindow()
  // shortcut: fixed wait for React to subscribe after load; replace with a renderer "ready" call if it ever misses.
  return new Promise((resolve) => win.webContents.once('did-finish-load', () => setTimeout(() => resolve(win), 300)))
}

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 820,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0B1220',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  main = mainWindow

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  // The app is a single local page; nothing may navigate the window that holds the preload bridge.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow.webContents.getURL()) e.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return mainWindow
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.vaultic.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  ensureEnvLoaded()
  registerVaultIpcHandlers()
  setPromptWindowOpener(openPromptWindow)
  createWindow()
  startAutoLockWatcher()
  setupTrayAndHotkey()
  startBrowserBridge()
  // Keep Chrome native-host config in sync with the current bridge token.
  installNativeMessagingHost()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// The clipboard is async, so hold the quit until a copied secret is gone.
app.on('will-quit', (e) => {
  if (!hasCopiedSecret()) return
  e.preventDefault()
  void clearCopiedSecret().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  // Keep running in the tray on macOS.
  if (process.platform !== 'darwin') app.quit()
})
