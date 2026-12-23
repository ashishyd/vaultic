// Bundles tests/*.test.ts with the esbuild that electron-vite already brings, then runs Node's test runner.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const out = mkdtempSync(join(tmpdir(), 'vaultic-test-'))
try {
  const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts'))
  await build({
    entryPoints: files.map((f) => join('tests', f)),
    outdir: out,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    // Tests run outside Electron: the stub keeps every file inside a throwaway folder.
    alias: { electron: resolve('tests/electron-stub.ts') },
    external: ['pdf-parse'],
    logLevel: 'error'
  })
  execFileSync(process.execPath, ['--test', ...files.map((f) => join(out, f.replace(/\.ts$/, '.cjs')))], {
    stdio: 'inherit',
    // The bundles live outside the repo, so point Node back at it for external packages.
    env: { ...process.env, NODE_PATH: resolve('node_modules') }
  })
} catch {
  process.exitCode = 1
} finally {
  rmSync(out, { recursive: true, force: true })
}
