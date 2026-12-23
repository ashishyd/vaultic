export function hostnameOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    const bare = !url.includes('://')
    if (bare && !/^(localhost|[^/\s]+\.[^/\s]+)(:\d+)?(\/|$)/.test(url)) return null
    return new URL(bare ? `https://${url}` : url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}
