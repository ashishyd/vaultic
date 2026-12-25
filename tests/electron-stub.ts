import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** A fresh folder per test process, so tests can never touch the real vault. */
export const userData = mkdtempSync(join(tmpdir(), 'vaultic-userdata-'))

export const app = { getPath: (): string => userData, getAppPath: (): string => userData }

/** No network in tests: a test that needs a response assigns its own `request`. */
export const net: { request: (options: { url: string }) => unknown } = {
  request: () => {
    throw new Error('No network in tests')
  }
}
export const session = {
  fromPartition: (): unknown => ({
    setPermissionRequestHandler: (): void => {},
    on: (): void => {},
    webRequest: { onBeforeRequest: (): void => {} },
    clearStorageData: async (): Promise<void> => {}
  })
}

/** What a rendered page "contains" after its scripts run; a test assigns `html`. */
export const rendered = { html: '' }
export class WebContentsView {
  webContents = {
    setAudioMuted: (): void => {},
    setUserAgent: (): void => {},
    setWindowOpenHandler: (): void => {},
    loadURL: async (): Promise<void> => {},
    executeJavaScript: async (code: string): Promise<unknown> =>
      code.includes('videoWidth') ? {} : { ready: true, html: rendered.html },
    close: (): void => {}
  }
}
