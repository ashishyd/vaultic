import { useEffect, useMemo, useState } from 'react'
import { useVaultStore } from '../stores/vault-store'
import { useToastStore } from '../stores/toast-store'
import { copyWithAutoClear } from '../lib/clipboard'
import { hostnameOf } from '../lib/url'
import { ConfirmDialog } from './ConfirmDialog'
import { PageHeader } from './PageHeader'
import { IconButton } from './IconButton'
import type { PasswordAnalysis, PasswordHistoryEntry } from '../../../preload/api-types'
import { UserIcon, CopyIcon, EyeIcon, StarIcon, PlusIcon, ShieldIcon } from './icons'

interface LoginListProps {
  onEdit: (id: string) => void
  onManageLabels: () => void
  onAdd: () => void
  onImportLogins: () => void
}

const PAGE_SIZE = 50

type LoginTab = 'accounts' | 'files'

/** File/archive passwords are saved with no username (see the bulk "Name: password" format). */
function isFilePassword(username: string): boolean {
  return !username.trim()
}

/** Picks readable black/white text for an arbitrary label background color. */
function textColorFor(hexColor: string): string {
  const hex = hexColor.replace('#', '')
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.6 ? '#0B1220' : '#FFFFFF'
}

export function LoginList({ onEdit, onManageLabels, onAdd, onImportLogins }: LoginListProps): JSX.Element {
  const { logins, labels, search, refresh, setSection } = useVaultStore()
  const push = useToastStore((s) => s.push)
  const [revealed, setRevealed] = useState<Map<string, string>>(new Map())
  const [pendingDelete, setPendingDelete] = useState<{ id: string; service: string } | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [copyingFromChrome, setCopyingFromChrome] = useState(false)
  const [activeLabelFilters, setActiveLabelFilters] = useState<Set<string>>(new Set())
  const [editingLabelsFor, setEditingLabelsFor] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [activeTab, setActiveTab] = useState<LoginTab>('accounts')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<Map<string, PasswordAnalysis>>(new Map())
  const [sortBy, setSortBy] = useState<'name' | 'changed'>('name')
  const [totp, setTotp] = useState<{ id: string; code: string; expiresAt: number } | null>(null)
  const [history, setHistory] = useState<{ id: string; entries: PasswordHistoryEntry[] } | null>(null)
  const [now, setNow] = useState(Date.now())

  // Tick only while a code is on screen, and drop it when it expires.
  useEffect(() => {
    if (!totp) return
    const timer = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= totp.expiresAt) setTotp(null)
    }, 500)
    return () => clearInterval(timer)
  }, [totp])

  useEffect(() => {
    let cancelled = false
    window.vaultAPI.analyzePasswords().then((results) => {
      if (!cancelled) setAnalysis(new Map(results.map((r) => [r.id, r])))
    })
    return () => {
      cancelled = true
    }
  }, [logins])

  const labelsById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels])

  const filePasswordCount = useMemo(() => logins.filter((l) => isFilePassword(l.username)).length, [logins])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return logins
      .filter((l) => isFilePassword(l.username) === (activeTab === 'files'))
      .filter(
        (l) =>
          !q ||
          [l.service, l.username, l.url, l.notes, ...l.labelIds.map((id) => labelsById.get(id)?.name)].some((v) =>
            v?.toLowerCase().includes(q)
          )
      )
      .filter((l) => activeLabelFilters.size === 0 || l.labelIds.some((id) => activeLabelFilters.has(id)))
      .sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
        return sortBy === 'changed' ? b.updatedAt - a.updatedAt : a.service.localeCompare(b.service)
      })
  }, [logins, search, activeLabelFilters, activeTab, sortBy, labelsById])

  // Reset pagination whenever the effective filter/search changes so a new,
  // narrower result set isn't hidden behind a stale "Load more" cutoff.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [search, activeLabelFilters, activeTab])

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length
  // Falls back to the first row so the detail pane is never empty while the list has items.
  const sel = filtered.find((l) => l.id === selectedId) ?? filtered[0] ?? null

  const selAnalysis = sel ? analysis.get(sel.id) : undefined
  const issue = [selAnalysis?.reused && 'Reused', selAnalysis?.stale && `${selAnalysis.ageDays} days old`]
    .filter(Boolean)
    .join(', ')

  function selectLogin(id: string): void {
    if (id === sel?.id) return
    // A revealed password must not outlive leaving its login.
    setRevealed(new Map())
    setTotp(null)
    setHistory(null)
    setEditingLabelsFor(null)
    setSelectedId(id)
  }

  function toggleLabelFilter(labelId: string): void {
    setActiveLabelFilters((prev) => {
      const next = new Set(prev)
      if (next.has(labelId)) next.delete(labelId)
      else next.add(labelId)
      return next
    })
  }

  async function toggleReveal(id: string): Promise<void> {
    if (revealed.has(id)) {
      setRevealed((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
      return
    }
    const password = await window.vaultAPI.revealLoginPassword(id)
    if (password !== null) {
      setRevealed((prev) => new Map(prev).set(id, password))
    } else {
      push('Touch ID failed or was cancelled', 'error')
    }
  }

  async function handleCopyPassword(id: string): Promise<void> {
    const ok = await window.vaultAPI.copyLoginPassword(id)
    push(ok ? 'Copied to clipboard' : 'Touch ID failed or was cancelled', ok ? 'success' : 'error')
  }

  // Enter on a login row (or the list itself) copies that login's password; other targets keep native behaviour.
  function handleListKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== 'Enter' || e.repeat) return
    const target = e.target as HTMLElement
    const rowId = target.closest<HTMLElement>('[data-login-id]')?.dataset.loginId
    if (!rowId && target !== e.currentTarget) return
    const id = rowId ?? sel?.id
    if (!id) return
    e.preventDefault()
    selectLogin(id)
    void handleCopyPassword(id)
  }

  function handleCopyUsername(username: string): void {
    copyWithAutoClear(username)
    push('Copied to clipboard', 'success')
  }

  async function handleCopyForChromeTab(): Promise<void> {
    setCopyingFromChrome(true)
    try {
      const result = await window.vaultAPI.getFrontmostBrowserTabUrl()
      const host = hostnameOf(result?.url)
      if (!host) {
        push("Couldn't read the active browser tab — is Chrome, Safari, or Edge frontmost?", 'error')
        return
      }
      const match = logins.find((l) => hostnameOf(l.url) === host)
      if (!match) {
        push(`No saved login matches ${host}`, 'info')
        return
      }
      const ok = await window.vaultAPI.copyLoginPassword(match.id)
      push(
        ok
          ? `Copied password for "${match.service}" (${result?.browser ?? 'browser'})`
          : 'Authentication failed or was cancelled',
        ok ? 'success' : 'error'
      )
    } finally {
      setCopyingFromChrome(false)
    }
  }

  async function handleCopyTotp(id: string): Promise<void> {
    const ok = await window.vaultAPI.copyTotpCode(id)
    push(ok ? 'Copied one-time code' : 'Authentication failed or was cancelled', ok ? 'success' : 'error')
  }

  async function handleShowTotp(id: string): Promise<void> {
    const result = await window.vaultAPI.getTotpCode(id)
    if (!result) {
      push('Touch ID failed or was cancelled', 'error')
      return
    }
    setNow(Date.now())
    setTotp({ id, code: result.code, expiresAt: Date.now() + result.remainingSeconds * 1000 })
  }

  async function toggleHistory(id: string): Promise<void> {
    if (history?.id === id) {
      setHistory(null)
      return
    }
    const entries = await window.vaultAPI.revealPasswordHistory(id)
    if (entries) setHistory({ id, entries })
    else push('Touch ID failed or was cancelled', 'error')
  }

  async function handleCopyOldPassword(password: string): Promise<void> {
    await window.vaultAPI.copyToClipboard(password)
    push('Copied to clipboard', 'success')
  }

  async function handleOpenWebsite(id: string): Promise<void> {
    if (!(await window.vaultAPI.openLogin(id))) push('This login has no web address to open', 'error')
  }

  async function handleToggleFavorite(id: string, favorite: boolean): Promise<void> {
    await window.vaultAPI.setLoginFavorite(id, !favorite)
    await refresh()
  }

  async function handleToggleLoginLabel(loginId: string, labelId: string): Promise<void> {
    await window.vaultAPI.toggleLoginLabel(loginId, labelId)
    await refresh()
  }

  async function handleConfirmDelete(): Promise<void> {
    if (!pendingDelete) return
    const { id, service } = pendingDelete
    await window.vaultAPI.deleteLogin(id)
    await refresh()
    setPendingDelete(null)
    push(`Deleted "${service}"`, 'success', {
      durationMs: 6000,
      action: {
        label: 'Undo',
        onClick: async () => {
          await window.vaultAPI.restoreLogin(id)
          await refresh()
          push('Restored', 'success')
        }
      }
    })
  }

  function toggleSelected(id: string): void {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectMode(): void {
    setSelectMode((prev) => !prev)
    setSelected(new Set())
    setExportStatus(null)
  }

  async function handleExport(): Promise<void> {
    setExporting(true)
    setExportStatus(null)
    try {
      const result = await window.vaultAPI.exportLoginsCsv([...selected])
      if (result.success) {
        setExportStatus(`Saved to ${result.filePath}. Import it into Chrome at chrome://password-manager/passwords → ⋮ → Import, then delete the file.`)
        setSelected(new Set())
      } else {
        setExportStatus('Export cancelled or failed.')
      }
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Logins"
        searchPlaceholder="Search logins…"
        actions={
          <>
            <button
              onClick={handleCopyForChromeTab}
              disabled={copyingFromChrome}
              className="rounded-lg border border-vt-border bg-transparent px-3.5 py-2 text-sm text-vt-text hover:bg-vt-surface2 disabled:opacity-50"
            >
              {copyingFromChrome ? 'Checking browser…' : 'Copy for current tab'}
            </button>
            <button
              onClick={onImportLogins}
              className="rounded-lg border border-vt-border bg-transparent px-3.5 py-2 text-sm text-vt-text hover:bg-vt-surface2"
            >
              Import from Chrome…
            </button>
            <button
              onClick={onAdd}
              className="inline-flex items-center gap-1.5 rounded-lg bg-vt-teal px-3.5 py-2 text-sm font-medium text-vt-bg hover:brightness-110"
            >
              Add login
              <PlusIcon size={14} />
            </button>
          </>
        }
      />

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[360px] shrink-0 flex-col border-r border-vt-border">
          <div className="flex flex-col gap-3 border-b border-vt-border px-4 py-4">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-vt-surface2 p-1 text-xs">
              <button
                onClick={() => setActiveTab('accounts')}
                className={`rounded-md py-1.5 ${activeTab === 'accounts' ? 'bg-vt-bg font-medium text-vt-text' : 'text-vt-muted'}`}
              >
                Accounts
              </button>
              <button
                onClick={() => setActiveTab('files')}
                className={`rounded-md py-1.5 ${activeTab === 'files' ? 'bg-vt-bg font-medium text-vt-text' : 'text-vt-muted'}`}
              >
                File passwords{filePasswordCount > 0 ? ` · ${filePasswordCount}` : ''}
              </button>
            </div>

            {/* Capped so a vault with dozens of labels doesn't push the list off screen. */}
            <div className="flex max-h-[68px] flex-wrap items-center gap-1.5 overflow-y-auto">
              {labels.map((label) => {
                const active = activeLabelFilters.has(label.id)
                return (
                  <button
                    key={label.id}
                    onClick={() => toggleLabelFilter(label.id)}
                    style={
                      active
                        ? { backgroundColor: label.color, color: textColorFor(label.color) }
                        : { borderColor: label.color, color: label.color }
                    }
                    className={`rounded-full px-2.5 py-1 text-xs ${active ? '' : 'border bg-transparent'}`}
                  >
                    {label.name}
                  </button>
                )
              })}
              <button onClick={onManageLabels} className="rounded-lg px-2 py-1 text-xs text-vt-muted hover:bg-vt-surface2 hover:text-vt-text">
                Manage labels…
              </button>
            </div>

            <div className="flex items-center gap-2">
              <select
              aria-label="Sort logins"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'name' | 'changed')}
              className="self-start rounded-lg border border-vt-border bg-vt-surface2 px-2 py-1 text-xs text-vt-muted outline-none focus:border-vt-teal"
            >
              <option value="name">Sort by name</option>
              <option value="changed">Recently changed</option>
            </select>
            <button
                onClick={toggleSelectMode}
                className="rounded-lg px-2 py-1 text-xs text-vt-muted hover:bg-vt-surface2 hover:text-vt-text"
              >
                {selectMode ? 'Cancel' : 'Select to export…'}
              </button>
              {selectMode && (
                <button
                  onClick={handleExport}
                  disabled={exporting || selected.size === 0}
                  className="ml-auto rounded-lg bg-vt-teal px-3 py-1.5 text-xs font-medium text-vt-bg hover:brightness-110 disabled:opacity-50"
                >
                  {exporting ? 'Exporting…' : `Export ${selected.size} selected`}
                </button>
              )}
            </div>
            {exportStatus && <p className="text-xs text-vt-muted">{exportStatus}</p>}
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {logins.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center text-vt-muted">
                <p className="text-sm">No logins saved yet.</p>
                <p className="text-xs">Add a site or account to get started.</p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center text-vt-muted">
                {activeTab === 'files' ? (
                  <>
                    <p className="text-sm">No file passwords yet.</p>
                    <p className="text-xs">Add one with the "Name: password" bulk-paste format (no username) to see it here.</p>
                  </>
                ) : (
                  <p className="text-sm">No logins match your filters.</p>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-0.5" tabIndex={-1} onKeyDown={handleListKeyDown}>
                {visible.map((login) => {
                  const active = login.id === sel?.id
                  return (
                    <div
                      key={login.id}
                      className={`flex items-center gap-2 rounded-lg px-2 ${active ? 'bg-vt-surface2 ring-1 ring-inset ring-vt-border' : 'hover:bg-vt-surface2/60'}`}
                    >
                      {selectMode && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${login.service}`}
                          checked={selected.has(login.id)}
                          onChange={() => toggleSelected(login.id)}
                        />
                      )}
                      <button
                        onClick={() => selectLogin(login.id)}
                        data-login-id={login.id}
                        aria-pressed={active}
                        className="flex min-w-0 flex-1 items-center gap-3 border-none bg-transparent py-2 text-left"
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-vt-surface2 text-sm font-semibold text-vt-text">
                          {login.service.charAt(0).toUpperCase()}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium text-vt-text">{login.service}</span>
                          {login.username && <span className="truncate text-xs text-vt-muted">{login.username}</span>}
                        </span>
                        {analysis.get(login.id)?.strength === 'weak' && (
                          <span className="rounded bg-vt-danger/10 px-1.5 py-0.5 text-[11px] text-vt-danger">Weak</span>
                        )}
                        {login.favorite && <StarIcon size={14} filled />}
                      </button>
                    </div>
                  )
                })}
                {remaining > 0 && (
                  <button
                    onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    className="mt-2 rounded-md px-2 py-1 text-xs text-vt-teal hover:bg-vt-surface2"
                  >
                    Load {Math.min(remaining, PAGE_SIZE)} more…
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1 overflow-y-auto px-7 py-6">
          {!sel ? (
            <div className="flex h-full items-center justify-center text-sm text-vt-muted">Select a login to see its details.</div>
          ) : (
            <div className="flex flex-col gap-6">
              <div className="flex flex-wrap items-center gap-4">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-vt-surface2 text-xl font-semibold">
                  {sel.service.charAt(0).toUpperCase()}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="truncate text-xl font-semibold">{sel.service}</h2>
                  {hostnameOf(sel.url) && <span className="truncate text-sm text-vt-muted">{hostnameOf(sel.url)}</span>}
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                  <IconButton onClick={() => handleToggleFavorite(sel.id, sel.favorite)} title={sel.favorite ? 'Unfavorite' : 'Favorite'}>
                    <StarIcon size={14} filled={sel.favorite} />
                  </IconButton>
                  <button
                    onClick={() => void handleCopyPassword(sel.id)}
                    className="rounded-lg bg-vt-teal px-3 py-1.5 text-sm font-medium text-vt-bg hover:brightness-110 disabled:opacity-50"
                  >
                    Copy password <span className="font-mono text-[11px]">↵</span>
                  </button>
                  <button
                    onClick={() => onEdit(sel.id)}
                    className="rounded-lg border border-vt-border px-3 py-1.5 text-sm text-vt-muted hover:bg-vt-surface2"
                  >
                    Edit
                  </button>
                </div>
              </div>

              <div className="flex flex-col rounded-xl border border-vt-border bg-vt-surface">
                {sel.username && (
                  <div className="flex items-center gap-3 border-b border-vt-border px-4 py-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-xs text-vt-muted">Username</span>
                      <span className="truncate text-sm">{sel.username}</span>
                    </div>
                    <IconButton onClick={() => handleCopyUsername(sel.username)} title="Copy username">
                      <UserIcon size={14} />
                    </IconButton>
                  </div>
                )}
                <div className="flex items-center gap-3 border-b border-vt-border px-4 py-3 last:border-b-0">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex items-center gap-2 text-xs text-vt-muted">
                      Password
                      {analysis.get(sel.id)?.strength === 'weak' && (
                        <span className="rounded bg-vt-danger/10 px-1.5 py-0.5 text-[11px] text-vt-danger">Weak</span>
                      )}
                    </span>
                    <span className="break-all font-mono text-xs">{revealed.get(sel.id) ?? '••••••••••••••••'}</span>
                    {issue && (
                      <span className="flex items-center gap-2 text-xs text-vt-danger">
                        {issue}
                        <button onClick={() => setSection('analysis')} className="text-vt-teal hover:underline">
                          Fix
                        </button>
                      </span>
                    )}
                  </div>
                  <IconButton onClick={() => toggleReveal(sel.id)} title={revealed.has(sel.id) ? 'Hide' : 'Show'}>
                    <EyeIcon size={14} />
                  </IconButton>
                  <IconButton onClick={() => handleCopyPassword(sel.id)} title="Copy password" tone="teal">
                    <CopyIcon size={14} />
                  </IconButton>
                </div>
                {sel.hasTotp && (
                  <div className="flex items-center gap-3 border-b border-vt-border px-4 py-3 last:border-b-0">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-xs text-vt-muted">One-time code</span>
                      {totp?.id === sel.id ? (
                        <span className="font-mono text-xs">
                          {totp.code}
                          <span className="ml-2 text-vt-muted">{Math.max(0, Math.ceil((totp.expiresAt - now) / 1000))}s</span>
                        </span>
                      ) : (
                        <span className="font-mono text-xs text-vt-muted">••••••</span>
                      )}
                    </div>
                    <IconButton onClick={() => void handleShowTotp(sel.id)} title="Show one-time code">
                      <EyeIcon size={14} />
                    </IconButton>
                    <IconButton onClick={() => void handleCopyTotp(sel.id)} title="Copy one-time code" tone="teal">
                      <ShieldIcon size={14} />
                    </IconButton>
                  </div>
                )}
                {hostnameOf(sel.url) && (
                  <div className="flex items-center gap-3 px-4 py-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-xs text-vt-muted">Website</span>
                      <span className="truncate text-sm">{hostnameOf(sel.url)}</span>
                    </div>
                    <button onClick={() => void handleOpenWebsite(sel.id)} className="rounded-lg border border-vt-border px-3 py-1.5 text-sm text-vt-muted hover:bg-vt-surface2">
                      Open
                    </button>
                  </div>
                )}
              </div>

              {sel.historyCount > 0 && (
                <div className="flex flex-col gap-2">
                  <button
                    onClick={() => void toggleHistory(sel.id)}
                    aria-expanded={history?.id === sel.id}
                    className="self-start text-xs text-vt-teal hover:underline"
                  >
                    {history?.id === sel.id ? 'Hide' : 'Show'} previous passwords ({sel.historyCount})
                  </button>
                  {history?.id === sel.id &&
                    history.entries.map((entry) => (
                      <div key={entry.replacedAt} className="flex items-center gap-3 rounded-xl border border-vt-border px-4 py-2">
                        <span className="min-w-0 flex-1 break-all font-mono text-xs">{entry.password}</span>
                        <span className="text-xs text-vt-muted">until {new Date(entry.replacedAt).toLocaleDateString()}</span>
                        <IconButton onClick={() => void handleCopyOldPassword(entry.password)} title="Copy previous password">
                          <CopyIcon size={14} />
                        </IconButton>
                      </div>
                    ))}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <span className="text-xs text-vt-muted">Labels</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(editingLabelsFor === sel.id ? labels : labels.filter((l) => sel.labelIds.includes(l.id))).map((label) => {
                    const assigned = sel.labelIds.includes(label.id)
                    return (
                      <button
                        key={label.id}
                        onClick={() => editingLabelsFor === sel.id && handleToggleLoginLabel(sel.id, label.id)}
                        style={
                          assigned
                            ? { backgroundColor: label.color, color: textColorFor(label.color) }
                            : { borderColor: label.color, color: label.color }
                        }
                        className={`rounded-full px-2.5 py-1 text-xs ${assigned ? '' : 'border bg-transparent'}`}
                      >
                        {label.name}
                      </button>
                    )
                  })}
                  {editingLabelsFor === sel.id && labels.length === 0 ? (
                    <button onClick={onManageLabels} className="text-xs text-vt-muted underline hover:text-vt-text">
                      Create a label
                    </button>
                  ) : (
                    <button
                      onClick={() => setEditingLabelsFor(editingLabelsFor === sel.id ? null : sel.id)}
                      className="rounded-full border border-dashed border-vt-border px-2.5 py-1 text-xs text-vt-muted hover:bg-vt-surface2"
                    >
                      {editingLabelsFor === sel.id ? 'Done' : '+ Label'}
                    </button>
                  )}
                </div>
              </div>

              {sel.notes && (
                <div className="flex flex-col gap-2">
                  <span className="text-xs text-vt-muted">Notes</span>
                  <p className="whitespace-pre-wrap text-sm">{sel.notes}</p>
                </div>
              )}

              <div className="flex items-center gap-3 border-t border-vt-border pt-4 text-xs text-vt-muted">
                <span>
                  Modified {new Date(sel.updatedAt).toLocaleDateString()} · Created {new Date(sel.createdAt).toLocaleDateString()}
                </span>
                <button
                  onClick={() => setPendingDelete({ id: sel.id, service: sel.service })}
                  className="ml-auto text-sm text-vt-danger hover:underline"
                >
                  Delete
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title="Delete login"
          message={`Delete "${pendingDelete.service}"? You'll have a few seconds to undo.`}
          onConfirm={handleConfirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  )
}
