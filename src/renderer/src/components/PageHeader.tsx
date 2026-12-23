import { useEffect, useRef, type ReactNode } from 'react'
import { useVaultStore } from '../stores/vault-store'

interface PageHeaderProps {
  title: string
  searchPlaceholder?: string
  actions?: ReactNode
}

export function PageHeader({ title, searchPlaceholder, actions }: PageHeaderProps): JSX.Element {
  const { search, setSearch, focusSearchToken } = useVaultStore()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!searchPlaceholder || focusSearchToken === 0) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusSearchToken, searchPlaceholder])

  return (
    <div className="flex flex-wrap items-center gap-4 border-b border-vt-border px-7 py-5">
      <h1 className="shrink-0 text-xl font-semibold">{title}</h1>
      {searchPlaceholder && (
        <input aria-label={searchPlaceholder}
          ref={inputRef}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={searchPlaceholder}
          className="min-w-[160px] max-w-xs flex-1 rounded-lg border border-vt-border bg-vt-surface2 px-3 py-2 text-sm outline-none focus:border-vt-teal"
        />
      )}
      {actions && <div className="ml-auto flex flex-wrap justify-end gap-2">{actions}</div>}
    </div>
  )
}
