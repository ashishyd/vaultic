import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** A fresh folder per test process, so tests can never touch the real vault. */
export const userData = mkdtempSync(join(tmpdir(), 'vaultic-userdata-'))

export const app = { getPath: (): string => userData, getAppPath: (): string => userData }
