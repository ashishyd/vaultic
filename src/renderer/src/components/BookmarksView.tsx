import { useEffect, useMemo, useRef, useState } from 'react'
import { useVaultStore } from '../stores/vault-store'
import { useToastStore } from '../stores/toast-store'
import type { BookmarkSummary } from '../../../preload/api-types'
import { ConfirmDialog } from './ConfirmDialog'
import { ImageLightbox } from './ImageLightbox'
import { ModalBackdrop } from './ModalBackdrop'
import { PageHeader } from './PageHeader'
import { IconButton } from './IconButton'
import {
  CopyIcon,
  PencilIcon,
  TrashIcon,
  PlusIcon,
  GlassesIcon,
  RefreshIcon,
  EyeIcon,
  AlertTriangleIcon,
  ImageIcon
} from './icons'

function isXHost(host: string): boolean {
  return /(^|\.)(x\.com|twitter\.com)$/i.test(host)
}

const TOOL_BUTTON =
  'inline-flex h-9 items-center gap-1.5 rounded-lg border border-vt-border px-3 text-xs text-vt-muted hover:bg-vt-surface2 disabled:opacity-50'

function formatLastVisited(ts: number): string {
  const diffMs = Date.now() - ts
  const minutes = Math.round(diffMs / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(ts).toLocaleDateString()
}

interface BookmarksViewProps {
  onEdit: (id: string) => void
  onAdd: () => void
  onImport: () => void
}

export function BookmarksView({ onEdit, onAdd, onImport }: BookmarksViewProps): JSX.Element {
  const { bookmarks, search, refresh, bookmarkPreviewBackfillTriggered, setBookmarkPreviewBackfillTriggered } =
    useVaultStore()
  const push = useToastStore((s) => s.push)
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null)
  const [lightboxImage, setLightboxImage] = useState<string | null>(null)
  const [refetching, setRefetching] = useState(false)
  const [checkingDead, setCheckingDead] = useState(false)
  const [collectingX, setCollectingX] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set())
  const [showDeadOnly, setShowDeadOnly] = useState(false)
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null)
  const [listView, setListView] = useState(false)
  const [pendingDead, setPendingDead] = useState<BookmarkSummary[] | null>(null)
  const awaitingSettle = useRef(false)
  const deadAtWaveStart = useRef<Set<string>>(new Set())

  function markPreviewWave(): void {
    deadAtWaveStart.current = new Set(
      useVaultStore.getState().bookmarks.filter((b) => b.linkStatus === 'dead').map((b) => b.id)
    )
    awaitingSettle.current = true
  }

  useEffect(() => {
    if (bookmarkPreviewBackfillTriggered || bookmarks.length === 0) return
    if (!bookmarks.some((b) => !b.previewFetchedAt)) return
    setBookmarkPreviewBackfillTriggered(true)
    markPreviewWave()
    void window.vaultAPI.fetchMissingBookmarkPreviews().then((result) => {
      if (result.success && result.queued) {
        push(`Fetching previews for ${result.queued} bookmark${result.queued === 1 ? '' : 's'}…`, 'info')
      } else {
        awaitingSettle.current = false
      }
    })
  }, [bookmarks, bookmarkPreviewBackfillTriggered, setBookmarkPreviewBackfillTriggered, push])

  useEffect(() => {
    return window.vaultAPI.onPreviewsSettled(() => {
      if (!awaitingSettle.current) return
      awaitingSettle.current = false
      void refresh().then(() => {
        const newlyDead = useVaultStore
          .getState()
          .bookmarks.filter(
            (b) => isXHost(b.host) && b.linkStatus === 'dead' && !deadAtWaveStart.current.has(b.id)
          )
        if (newlyDead.length > 0) setPendingDead(newlyDead)
      })
    })
  }, [refresh])

  const deadCount = useMemo(() => bookmarks.filter((b) => b.linkStatus === 'dead').length, [bookmarks])

  const folders = useMemo(() => {
    const counts = new Map<string, number>()
    let unfiled = 0
    for (const b of bookmarks) {
      if (b.folder) counts.set(b.folder, (counts.get(b.folder) ?? 0) + 1)
      else unfiled++
    }
    return {
      named: [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      unfiled
    }
  }, [bookmarks])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return bookmarks
      .filter(
        (b) =>
          (!showDeadOnly || b.linkStatus === 'dead') &&
          (selectedFolder === null || (selectedFolder === '' ? !b.folder : b.folder === selectedFolder)) &&
          (!q ||
            b.title.toLowerCase().includes(q) ||
            b.host.toLowerCase().includes(q) ||
            (b.folder ?? '').toLowerCase().includes(q))
      )
      .sort((a, b) => a.title.localeCompare(b.title))
  }, [bookmarks, search, showDeadOnly, selectedFolder])

  async function handleOpen(id: string): Promise<void> {
    const ok = await window.vaultAPI.openBookmark(id)
    if (!ok) push('Touch ID failed or was cancelled', 'error')
    else await refresh()
  }

  async function handleOpenIncognito(id: string): Promise<void> {
    const { ok, reason } = await window.vaultAPI.openBookmarkIncognito(id)
    if (ok) {
      await refresh()
      return
    }
    push(
      reason === 'no-browser'
        ? 'No private-browsing capable browser found (Chrome, Brave, Edge or Firefox)'
        : 'Touch ID failed or was cancelled',
      'error'
    )
  }

  async function handleCopy(id: string): Promise<void> {
    const ok = await window.vaultAPI.copyBookmarkUrl(id)
    push(ok ? 'Link copied' : 'Touch ID failed or was cancelled', ok ? 'success' : 'error')
  }

  function toggleSelected(id: string): void {
    setSelected((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectMode(): void {
    setSelectMode((on) => !on)
    setSelected(new Set())
  }

  function selectShown(): void {
    setSelected(new Set(filtered.map((b) => b.id)))
  }

  async function handleRefetch(ids?: string[]): Promise<void> {
    setRefetching(true)
    try {
      markPreviewWave()
      const result = await window.vaultAPI.refetchAllBookmarkPreviews(ids)
      if (result.success) {
        if (!result.queued) awaitingSettle.current = false
        push(
          result.queued
            ? `Refreshing previews for ${result.queued} bookmark${result.queued === 1 ? '' : 's'}…`
            : 'No bookmarks to refresh',
          'info'
        )
        if (ids) {
          setSelectMode(false)
          setSelected(new Set())
        }
      } else {
        awaitingSettle.current = false
        push(result.error ?? 'Touch ID failed or was cancelled', 'error')
      }
    } finally {
      setRefetching(false)
    }
  }

  async function handleCollectX(): Promise<void> {
    setCollectingX(true)
    try {
      const result = await window.vaultAPI.collectXThumbnails(selected.size > 0 ? [...selected] : undefined)
      if (!result.success) {
        push(result.error, 'error')
        return
      }
      await refresh()
      if (result.removed.length > 0) pushRemoved(result.removed, `${result.removed.length} gone X posts`)
      const counts = `Saved ${result.saved} of ${result.total} X thumbnails`
      if (result.total === 0) push('No X posts need a thumbnail', 'info')
      else if (result.stopped === 'misses') {
        push(`${counts}. Stopped: X showed no media for several posts in a row`, 'error')
      } else if (result.stopped === 'failed') push(`${counts}. Stopped: the vault locked or could not save`, 'error')
      else push(counts, result.saved > 0 ? 'success' : 'info')
    } finally {
      setCollectingX(false)
    }
  }

  async function handleCheckDeadLinks(): Promise<void> {
    setCheckingDead(true)
    try {
      markPreviewWave()
      const result = await window.vaultAPI.checkDeadLinks()
      if (result.success) {
        if (!result.queued) awaitingSettle.current = false
        push(
          result.queued
            ? `Checking ${result.queued} bookmark${result.queued === 1 ? '' : 's'} for dead links…`
            : 'No bookmarks to check',
          'info'
        )
      } else {
        awaitingSettle.current = false
        push(result.error ?? 'Touch ID failed or was cancelled', 'error')
      }
    } finally {
      setCheckingDead(false)
    }
  }

  async function handleRemoveDeadX(): Promise<void> {
    if (!pendingDead) return
    const items = pendingDead
    setPendingDead(null)
    for (const b of items) await window.vaultAPI.deleteBookmark(b.id)
    await refresh()
    const label = items.length === 1 ? `"${items[0].title}"` : `${items.length} dead X posts`
    pushRemoved(
      items.map((b) => b.id),
      label
    )
  }

  function pushRemoved(ids: string[], label: string): void {
    push(`Removed ${label}`, 'success', {
      durationMs: 6000,
      action: {
        label: 'Undo',
        onClick: async () => {
          for (const id of ids) await window.vaultAPI.restoreBookmark(id)
          await refresh()
          push('Restored', 'success')
        }
      }
    })
  }

  function startRenameFolder(folder: string): void {
    setRenamingFolder(folder)
    setRenameValue(folder)
  }

  async function handleRenameFolder(): Promise<void> {
    if (!renamingFolder) return
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === renamingFolder) {
      setRenamingFolder(null)
      return
    }
    setRenaming(true)
    try {
      const result = await window.vaultAPI.renameBookmarkFolder(renamingFolder, trimmed)
      if (result.success) {
        if (selectedFolder === renamingFolder) setSelectedFolder(trimmed)
        await refresh()
        push(
          `Renamed to "${trimmed}" for ${result.count} bookmark${result.count === 1 ? '' : 's'}`,
          'success'
        )
        setRenamingFolder(null)
      } else {
        push(result.error ?? 'Could not rename folder', 'error')
      }
    } finally {
      setRenaming(false)
    }
  }

  async function handleMoveToFolder(id: string, folder: string): Promise<void> {
    const bookmark = bookmarks.find((b) => b.id === id)
    if (!bookmark || (bookmark.folder ?? '') === folder) return
    await window.vaultAPI.setBookmarkFolder(id, folder || undefined)
    await refresh()
    push(folder ? `Moved to "${folder}"` : 'Removed from folder', 'success')
  }

  function revealThumbnail(id: string): void {
    setRevealedIds((prev) => new Set(prev).add(id))
  }

  async function handleConfirmDelete(): Promise<void> {
    if (!pendingDelete) return
    const { id, title } = pendingDelete
    await window.vaultAPI.deleteBookmark(id)
    await refresh()
    setPendingDelete(null)
    push(`Deleted "${title}"`, 'success', {
      durationMs: 6000,
      action: {
        label: 'Undo',
        onClick: async () => {
          await window.vaultAPI.restoreBookmark(id)
          await refresh()
          push('Restored', 'success')
        }
      }
    })
  }

  const xButton = bookmarks.some((b) => isXHost(b.host)) && (
    <button
      onClick={() => void handleCollectX()}
      disabled={collectingX}
      title="Sign in to X and collect video thumbnails"
      className={TOOL_BUTTON}
    >
      <ImageIcon size={14} />
      {collectingX ? 'Collecting…' : 'X thumbnails'}
    </button>
  )

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Bookmarks"
        searchPlaceholder="Search bookmarks…"
        actions={
          <>
            <button
              onClick={onImport}
              className="h-9 rounded-lg border border-vt-border px-3 text-xs hover:bg-vt-surface2"
            >
              Import from Chrome
            </button>
            <button
              onClick={onAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-vt-teal px-3 text-xs font-medium text-vt-bg hover:brightness-110"
            >
              Add link
              <PlusIcon size={14} />
            </button>
          </>
        }
        toolbar={
          selectMode ? (
            <>
              <button onClick={toggleSelectMode} className={TOOL_BUTTON}>
                Cancel
              </button>
              <button onClick={selectShown} disabled={filtered.length === 0} className={TOOL_BUTTON}>
                Select shown
              </button>
              <span role="status" className="ml-1 text-xs">
                {selected.size} selected
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {xButton}
                <button
                  onClick={() => void handleRefetch([...selected])}
                  disabled={refetching || selected.size === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-vt-teal px-3 text-xs font-medium text-vt-bg hover:brightness-110 disabled:opacity-50"
                >
                  <RefreshIcon size={14} className={refetching ? 'animate-spin' : undefined} />
                  {refetching ? 'Refreshing…' : `Refresh ${selected.size} preview${selected.size === 1 ? '' : 's'}`}
                </button>
              </div>
            </>
          ) : (
            <>
              <div role="group" aria-label="View" className="flex h-9 overflow-hidden rounded-lg border border-vt-border text-xs">
                {(['Grid', 'List'] as const).map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={listView === (mode === 'List')}
                    onClick={() => setListView(mode === 'List')}
                    className={`h-full px-3 ${listView === (mode === 'List') ? 'bg-vt-surface2 text-vt-text' : 'text-vt-muted'}`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
              <button onClick={toggleSelectMode} className={TOOL_BUTTON}>
                Select
              </button>
              {deadCount > 0 && (
                <button
                  onClick={() => setShowDeadOnly((v) => !v)}
                  className={`h-9 rounded-lg border px-3 text-xs font-medium ${
                    showDeadOnly
                      ? 'border-vt-danger bg-vt-danger/10 text-vt-danger'
                      : 'border-vt-border text-vt-danger hover:bg-vt-surface2'
                  }`}
                >
                  {showDeadOnly ? 'Showing dead links' : `${deadCount} dead link${deadCount === 1 ? '' : 's'}`}
                </button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {xButton}
                <button onClick={() => void handleRefetch()} title="Refresh all previews" className={TOOL_BUTTON}>
                  <RefreshIcon size={14} className={refetching ? 'animate-spin' : undefined} />
                  Refresh previews
                </button>
                <button
                  onClick={() => void handleCheckDeadLinks()}
                  title="Check all bookmarks for dead links"
                  className={TOOL_BUTTON}
                >
                  <AlertTriangleIcon size={14} className={checkingDead ? 'animate-pulse' : undefined} />
                  Check links
                </button>
              </div>
            </>
          )
        }
      />

      {folders.named.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-vt-border px-7 py-3">
          <button
            onClick={() => setSelectedFolder(null)}
            className={`rounded-full border px-3 py-1 text-xs font-medium ${
              selectedFolder === null
                ? 'border-vt-teal bg-vt-teal/10 text-vt-teal'
                : 'border-vt-border text-vt-muted hover:bg-vt-surface2'
            }`}
          >
            All <span className="opacity-70">{bookmarks.length}</span>
          </button>
          {folders.named.map(([folder, count]) => (
            <span
              key={folder}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setDragOverFolder(folder)
              }}
              onDragLeave={() => setDragOverFolder((cur) => (cur === folder ? null : cur))}
              onDrop={(e) => {
                e.preventDefault()
                setDragOverFolder(null)
                const id = e.dataTransfer.getData('text/vaultic-bookmark-id')
                if (id) void handleMoveToFolder(id, folder)
              }}
              className={`inline-flex items-center overflow-hidden rounded-full border text-xs font-medium ${
                dragOverFolder === folder
                  ? 'border-vt-teal bg-vt-teal/20 text-vt-teal'
                  : selectedFolder === folder
                    ? 'border-vt-teal bg-vt-teal/10 text-vt-teal'
                    : 'border-vt-border text-vt-muted'
              }`}
            >
              <button
                onClick={() => setSelectedFolder((cur) => (cur === folder ? null : folder))}
                className="py-1 pl-3 pr-1.5 hover:bg-vt-surface2"
              >
                {folder} <span className="opacity-70">{count}</span>
              </button>
              <button
                onClick={() => startRenameFolder(folder)}
                title={`Rename "${folder}"`}
                className="border-l border-vt-border px-1.5 py-1 opacity-60 hover:bg-vt-surface2 hover:opacity-100"
              >
                <PencilIcon size={10} />
              </button>
            </span>
          ))}
          {folders.unfiled > 0 && (
            <button
              onClick={() => setSelectedFolder((cur) => (cur === '' ? null : ''))}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setDragOverFolder('')
              }}
              onDragLeave={() => setDragOverFolder((cur) => (cur === '' ? null : cur))}
              onDrop={(e) => {
                e.preventDefault()
                setDragOverFolder(null)
                const id = e.dataTransfer.getData('text/vaultic-bookmark-id')
                if (id) void handleMoveToFolder(id, '')
              }}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                dragOverFolder === ''
                  ? 'border-vt-teal bg-vt-teal/20 text-vt-teal'
                  : selectedFolder === ''
                    ? 'border-vt-teal bg-vt-teal/10 text-vt-teal'
                    : 'border-vt-border text-vt-muted hover:bg-vt-surface2'
              }`}
            >
              No folder <span className="opacity-70">{folders.unfiled}</span>
            </button>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-7 py-6">
        {bookmarks.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-vt-muted">
            <p className="text-sm">No private bookmarks yet.</p>
            <p className="text-xs">Add a link manually, or pick some from Chrome.</p>
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-vt-muted">No bookmarks match your search.</p>
        ) : (
          <div className={listView ? 'flex flex-col gap-2' : 'grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4'}>
            {filtered.map((b) =>
              listView ? (
                <article
                  key={b.id}
                  draggable={!selectMode}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/vaultic-bookmark-id', b.id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  className={`flex items-center gap-3 rounded-xl border bg-vt-surface py-2.5 pl-3.5 pr-1.5 ${
                    selected.has(b.id)
                      ? 'border-vt-teal'
                      : b.linkStatus === 'dead'
                        ? 'border-vt-danger/50'
                        : 'border-vt-border'
                  }`}
                >
                  {selectMode && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${b.title}`}
                      checked={selected.has(b.id)}
                      onChange={() => toggleSelected(b.id)}
                    />
                  )}
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-vt-surface2 text-sm font-semibold text-vt-muted">
                    {b.host.replace(/^www\./, '').charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={b.previewDescription}>
                      {b.title}
                    </p>
                    <p className="truncate text-xs text-vt-muted">
                      {b.host}
                      {b.folder && <span> · {b.folder}</span>}
                      {b.linkStatus === 'dead' && <span className="text-vt-danger"> · Link appears dead</span>}
                    </p>
                  </div>
                  <span className="hidden w-36 shrink-0 text-[11px] text-vt-muted sm:block">
                    {b.visitCount > 0 && b.lastVisitedAt ? `${b.visitCount}× · ${formatLastVisited(b.lastVisitedAt)}` : 'Not visited yet'}
                  </span>
                  <div className="flex shrink-0 items-center">
                    <button
                      onClick={() => void handleOpen(b.id)}
                      title="Open (Touch ID)"
                      className="mr-1.5 h-[30px] rounded-lg border-none bg-vt-surface2 px-3.5 text-xs hover:brightness-125"
                    >
                      Open
                    </button>
                    <IconButton onClick={() => handleOpenIncognito(b.id)} title="Open in incognito/private window (Touch ID)">
                      <GlassesIcon size={14} />
                    </IconButton>
                    <IconButton onClick={() => handleCopy(b.id)} title="Copy link">
                      <CopyIcon size={14} />
                    </IconButton>
                    <IconButton onClick={() => onEdit(b.id)} title="Edit">
                      <PencilIcon size={14} />
                    </IconButton>
                    <IconButton onClick={() => setPendingDelete({ id: b.id, title: b.title })} title="Delete" tone="danger">
                      <TrashIcon size={14} />
                    </IconButton>
                  </div>
                </article>
              ) : (
              <article
                key={b.id}
                draggable={!selectMode}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/vaultic-bookmark-id', b.id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                className={`relative flex flex-col overflow-hidden rounded-xl border bg-vt-surface ${
                  selected.has(b.id)
                    ? 'border-vt-teal'
                    : b.linkStatus === 'dead'
                      ? 'border-vt-danger/50'
                      : 'border-vt-border'
                }`}
              >
                {selectMode && (
                  <label className="absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md bg-vt-bg/80">
                    <input
                      type="checkbox"
                      aria-label={`Select ${b.title}`}
                      checked={selected.has(b.id)}
                      onChange={() => toggleSelected(b.id)}
                    />
                  </label>
                )}
                {b.previewImage && b.sensitive && !revealedIds.has(b.id) ? (
                  <button
                    type="button"
                    onClick={() => revealThumbnail(b.id)}
                    className="relative h-[120px] w-full overflow-hidden border-b border-vt-border focus:outline-none focus-visible:ring-2 focus-visible:ring-vt-teal"
                    title="Sensitive — click to reveal"
                  >
                    <img src={b.previewImage} alt="" className="h-full w-full object-cover blur-md" />
                    <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-black/30 text-xs text-white">
                      <EyeIcon size={14} />
                      Sensitive · click to reveal
                    </span>
                  </button>
                ) : b.previewImage ? (
                  <button
                    type="button"
                    onClick={() => setLightboxImage(b.previewImage!)}
                    className="h-[120px] w-full overflow-hidden border-b border-vt-border focus:outline-none focus-visible:ring-2 focus-visible:ring-vt-teal"
                    title="View full image"
                  >
                    <img src={b.previewImage} alt="" className="h-full w-full object-cover transition hover:brightness-110" />
                  </button>
                ) : (
                  <div className="flex h-[120px] w-full items-center justify-center border-b border-vt-border bg-vt-surface2 text-2xl font-semibold text-vt-muted">
                    {b.host.replace(/^www\./, '').charAt(0).toUpperCase()}
                  </div>
                )}

                <div className="flex min-w-0 flex-1 flex-col gap-1 px-3.5 py-3">
                  <p className="truncate text-sm font-medium" title={b.previewDescription}>
                    {b.title}
                  </p>
                  <p className="truncate text-xs text-vt-muted">
                    {b.host}
                    {b.folder && <span> · {b.folder}</span>}
                  </p>
                  {b.linkStatus === 'dead' ? (
                    <p className="flex items-center gap-1 text-[11px] font-medium text-vt-danger">
                      <AlertTriangleIcon size={11} />
                      Link appears dead — edit or delete
                    </p>
                  ) : (
                    <p className="text-[11px] text-vt-muted">
                      {b.visitCount > 0 && b.lastVisitedAt
                        ? `Visited ${b.visitCount}× · last ${formatLastVisited(b.lastVisitedAt)}`
                        : 'Not visited yet'}
                    </p>
                  )}
                </div>

                <div className="flex items-center pb-3 pl-3.5 pr-1.5">
                  <button
                    onClick={() => void handleOpen(b.id)}
                    title="Open (Touch ID)"
                    className="mr-1.5 h-[30px] flex-1 rounded-lg border-none bg-vt-surface2 text-xs hover:brightness-125"
                  >
                    Open
                  </button>
                  <IconButton onClick={() => handleOpenIncognito(b.id)} title="Open in incognito/private window (Touch ID)">
                    <GlassesIcon size={14} />
                  </IconButton>
                  <IconButton onClick={() => handleCopy(b.id)} title="Copy link">
                    <CopyIcon size={14} />
                  </IconButton>
                  <IconButton onClick={() => onEdit(b.id)} title="Edit">
                    <PencilIcon size={14} />
                  </IconButton>
                  <IconButton onClick={() => setPendingDelete({ id: b.id, title: b.title })} title="Delete" tone="danger">
                    <TrashIcon size={14} />
                  </IconButton>
                </div>
              </article>
              )
            )}
          </div>
        )}
      </div>

      {pendingDead && (
        <ConfirmDialog
          title={pendingDead.length === 1 ? 'This X post looks gone' : `${pendingDead.length} X posts look gone`}
          message={
            pendingDead.length === 1
              ? `"${pendingDead[0].title}" returned 404. Keep the bookmark, or remove it?`
              : `${pendingDead
                  .slice(0, 8)
                  .map((b) => b.title)
                  .join(', ')}${pendingDead.length > 8 ? '…' : ''} — keep them, or remove them?`
          }
          cancelLabel="Keep"
          confirmLabel="Remove"
          onCancel={() => setPendingDead(null)}
          onConfirm={() => void handleRemoveDeadX()}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete bookmark"
          message={`Delete "${pendingDelete.title}"? You'll have a few seconds to undo.`}
          onConfirm={handleConfirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {lightboxImage && <ImageLightbox src={lightboxImage} onClose={() => setLightboxImage(null)} />}

      {renamingFolder !== null && (
        <ModalBackdrop onClose={() => setRenamingFolder(null)}>
          <div
            className="w-full max-w-sm rounded-2xl border border-vt-border bg-vt-surface p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="mb-1 text-sm font-semibold">Rename folder</h2>
            <p className="mb-3 text-xs text-vt-muted">
              Renames every bookmark currently in &quot;{renamingFolder}&quot; at once.
            </p>
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleRenameFolder()}
              className="mb-3 w-full rounded-lg border border-vt-border bg-vt-surface2 px-3 py-2 text-sm outline-none focus:border-vt-teal"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRenamingFolder(null)}
                className="rounded-lg border border-vt-border px-3 py-1.5 text-sm text-vt-muted hover:bg-vt-surface2"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleRenameFolder()}
                disabled={!renameValue.trim() || renaming}
                className="rounded-lg bg-vt-teal px-3 py-1.5 text-sm font-medium text-vt-bg hover:brightness-110 disabled:opacity-50"
              >
                {renaming ? 'Renaming…' : 'Rename'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}
    </div>
  )
}
