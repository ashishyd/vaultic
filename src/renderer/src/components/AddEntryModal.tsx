import { useState } from 'react'
import { useVaultStore } from '../stores/vault-store'
import type { Section } from '../stores/vault-store'
import { useEscapeKey } from '../lib/use-escape-key'
import { ModalBackdrop } from './ModalBackdrop'

interface AddEntryModalProps {
  section: Section
  onClose: () => void
}

/**
 * Parses lines shaped "Name: username / password" into login entries.
 * Also accepts "Name: password" with no slash (e.g. an encrypted file's
 * single passphrase, with no separate username) — username is left blank.
 * Invalid lines are skipped.
 */
function parseBulkLoginsText(text: string): Array<{ service: string; username: string; password: string }> {
  const results: Array<{ service: string; username: string; password: string }> = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const service = line.slice(0, colonIdx).trim()
    const rest = line.slice(colonIdx + 1).trim()
    if (!service || !rest) continue
    const slashIdx = rest.indexOf('/')
    const username = slashIdx === -1 ? '' : rest.slice(0, slashIdx).trim()
    const password = (slashIdx === -1 ? rest : rest.slice(slashIdx + 1)).trim()
    if (!password) continue
    results.push({ service, username, password })
  }
  return results
}

export function AddEntryModal({ section, onClose }: AddEntryModalProps): JSX.Element {
  const refresh = useVaultStore((s) => s.refresh)
  useEscapeKey(onClose)

  const [project, setProject] = useState('')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [service, setService] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [url, setUrl] = useState('')
  const [notes, setNotes] = useState('')
  const [totpSecret, setTotpSecret] = useState('')
  const [bulkText, setBulkText] = useState('')
  const [mode, setMode] = useState<'single' | 'bulk'>('single')
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleGenerate(target: 'password' | 'value'): Promise<void> {
    setGenerating(true)
    try {
      const generated = await window.vaultAPI.generateStrongPassword()
      if (target === 'password') setPassword(generated)
      else setValue(generated)
    } finally {
      setGenerating(false)
    }
  }

  async function handleSave(): Promise<void> {
    setError(null)
    setSaving(true)
    try {
      if (section === 'keys') {
        if (mode === 'bulk') {
          if (!project.trim()) {
            setError('Project tag is required.')
            return
          }
          const entries = bulkText
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('#') && line.includes('='))
            .map((line) => {
              const eq = line.indexOf('=')
              let v = line.slice(eq + 1).trim()
              if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
                v = v.slice(1, -1)
              }
              return { project: project.trim(), name: line.slice(0, eq).trim().replace(/^export\s+/, ''), value: v }
            })
            .filter((e) => e.name && e.value)
          if (entries.length === 0) {
            setError('No valid KEY=VALUE pairs found.')
            return
          }
          // Empty means replacing existing keys was declined.
          if ((await window.vaultAPI.addApiKeys(entries)).length === 0) {
            setError('Could not save — authentication was declined.')
            return
          }
        } else {
          if (!project.trim() || !name.trim() || !value.trim()) {
            setError('Project, name, and value are required.')
            return
          }
          await window.vaultAPI.addApiKey({
            project: project.trim(),
            name: name.trim(),
            value: value.trim(),
            notes: notes.trim() || undefined
          })
        }
      } else if (mode === 'bulk') {
        const entries = parseBulkLoginsText(bulkText)
        if (entries.length === 0) {
          setError('No valid "Name: username / password" lines found.')
          return
        }
        await window.vaultAPI.addLogins(entries)
      } else {
        if (!service.trim() || !password.trim()) {
          setError('Service and password are required.')
          return
        }
        await window.vaultAPI.addLogin({
          service: service.trim(),
          username: username.trim(),
          password: password.trim(),
          url: url.trim() || undefined,
          notes: notes.trim() || undefined,
          totpSecret: totpSecret.trim() || undefined
        })
      }
      await refresh()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalBackdrop onClose={onClose}>
      <div
        className="w-full max-w-md rounded-2xl border border-vt-border bg-vt-surface p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-4 text-sm font-semibold">Add {section === 'keys' ? 'API Key' : 'Login'}</h2>

        <div className="mb-3 flex gap-1 rounded-lg bg-vt-surface2 p-1 text-xs">
          <button
            onClick={() => setMode('single')}
            className={`flex-1 rounded-md py-1 ${mode === 'single' ? 'bg-vt-teal text-vt-bg' : 'text-vt-muted'}`}
          >
            {section === 'keys' ? 'Single key' : 'Single login'}
          </button>
          <button
            onClick={() => setMode('bulk')}
            className={`flex-1 rounded-md py-1 ${mode === 'bulk' ? 'bg-vt-teal text-vt-bg' : 'text-vt-muted'}`}
          >
            {section === 'keys' ? 'Paste .env' : 'Paste list'}
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {section === 'keys' ? (
            <>
              <Field label="Project" value={project} onChange={setProject} placeholder="e.g. viblix" />
              {mode === 'single' ? (
                <>
                  <Field label="Key name" value={name} onChange={setName} placeholder="ANTHROPIC_API_KEY" />
                  <Field
                    label="Value"
                    value={value}
                    onChange={setValue}
                    placeholder="sk-..."
                    mono
                    onGenerate={() => void handleGenerate('value')}
                    generating={generating}
                  />
                  <Field label="Notes (optional)" value={notes} onChange={setNotes} />
                </>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-medium text-vt-muted">Paste .env contents</label>
                  <textarea aria-label="Paste .env contents"
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    rows={6}
                    className="w-full rounded-lg border border-vt-border bg-vt-surface2 px-3 py-2 font-mono text-xs outline-none focus:border-vt-teal"
                    placeholder={'ANTHROPIC_API_KEY=sk-...\nYOUTUBE_API_KEY=...'}
                  />
                </div>
              )}
            </>
          ) : mode === 'single' ? (
            <>
              <Field label="Service" value={service} onChange={setService} placeholder="e.g. GitHub" />
              <Field
                label="Username / email (optional)"
                value={username}
                onChange={setUsername}
                placeholder="Leave blank for file passwords"
              />
              <Field
                label="Password"
                value={password}
                onChange={setPassword}
                mono
                type="password"
                onGenerate={() => void handleGenerate('password')}
                generating={generating}
              />
              <Field label="URL (optional)" value={url} onChange={setUrl} placeholder="https://" />
              <Field
                label="TOTP secret (optional)"
                value={totpSecret}
                onChange={setTotpSecret}
                placeholder="Base32 or otpauth://…"
                mono
              />
              <Field label="Notes (optional)" value={notes} onChange={setNotes} />
            </>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-vt-muted">
                Paste a list — one login per line
              </label>
              <textarea aria-label="Paste a list — one login per line"
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                rows={8}
                className="w-full rounded-lg border border-vt-border bg-vt-surface2 px-3 py-2 font-mono text-xs outline-none focus:border-vt-teal"
                placeholder={
                  'GitHub: myuser / mypassword123\nGmail: me@gmail.com / anotherpassword\nBackup Archive: mypassphrase'
                }
              />
              <p className="mt-1 text-[11px] text-vt-muted">
                Format: Name: username / password — or Name: password when there&apos;s no username (e.g. an
                encrypted file).
              </p>
            </div>
          )}

          {error && <p className="text-xs text-vt-danger">{error}</p>}

          <div className="mt-2 flex justify-end gap-2">
            <button
              onClick={onClose}
              className="rounded-lg border border-vt-border px-3 py-1.5 text-sm text-vt-muted hover:bg-vt-surface2"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="rounded-lg bg-vt-teal px-3 py-1.5 text-sm font-medium text-vt-bg hover:brightness-110 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  )
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  mono,
  type = 'text',
  onGenerate,
  generating
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  mono?: boolean
  type?: string
  onGenerate?: () => void
  generating?: boolean
}): JSX.Element {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="block text-xs font-medium text-vt-muted">{label}</label>
        {onGenerate && (
          <button
            type="button"
            onClick={onGenerate}
            disabled={generating}
            className="text-[11px] font-medium text-vt-teal hover:underline disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Generate'}
          </button>
        )}
      </div>
      <input
        aria-label={label}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full rounded-lg border border-vt-border bg-vt-surface2 px-3 py-2 text-sm outline-none focus:border-vt-teal ${mono ? 'font-mono' : ''}`}
      />
    </div>
  )
}
