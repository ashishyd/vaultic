import { readFile } from 'fs/promises'

export interface ExportableLogin {
  service: string
  url?: string
  username: string
  password: string
  notes?: string
}

export interface CsvLoginRow {
  service: string
  url?: string
  username: string
  password: string
  notes?: string
}

/** Minimal RFC4180-ish CSV parser: quoted fields may hold commas, quotes and newlines. */
function parseCsv(content: string): string[][] {
  const records: string[][] = []
  let fields: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    if (inQuotes) {
      if (c !== '"') cur += c
      else if (content[i + 1] === '"') {
        cur += '"'
        i++
      } else inQuotes = false
    } else if (c === '"' && cur === '') {
      inQuotes = true
    } else if (c === ',') {
      fields.push(cur)
      cur = ''
    } else if (c === '\n' || (c === '\r' && content[i + 1] === '\n')) {
      if (c === '\r') i++
      records.push([...fields, cur])
      fields = []
      cur = ''
    } else {
      cur += c
    }
  }
  // Failing loudly beats silently swallowing every row after a stray quote.
  if (inQuotes) throw new Error('This file has an unterminated quoted field.')
  records.push([...fields, cur])
  return records.filter((r) => r.length > 1 || r[0] !== '')
}

function hostnameFromUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

/**
 * Parses the CSV format produced by Chrome/Edge/Brave/Firefox "Export passwords"
 * (header: name,url,username,password[,note]).
 */
export async function parseLoginsCsvFile(filePath: string): Promise<CsvLoginRow[]> {
  const content = await readFile(filePath, 'utf8')
  const records = parseCsv(content)
  if (records.length === 0) return []

  const header = records[0].map((h) => h.trim().toLowerCase())
  const nameIdx = header.indexOf('name')
  const urlIdx = header.indexOf('url')
  const userIdx = header.indexOf('username')
  const passIdx = header.indexOf('password')
  const noteIdx = header.indexOf('note')

  if (userIdx === -1 || passIdx === -1) {
    throw new Error('This file does not look like a browser password export (missing username/password columns).')
  }

  const rows: CsvLoginRow[] = []
  for (let i = 1; i < records.length; i++) {
    const fields = records[i]
    const username = fields[userIdx]?.trim() ?? ''
    const password = fields[passIdx] ?? ''
    if (!username && !password) continue

    const url = urlIdx !== -1 ? fields[urlIdx]?.trim() || undefined : undefined
    const name = nameIdx !== -1 ? fields[nameIdx]?.trim() || undefined : undefined
    const notes = noteIdx !== -1 ? fields[noteIdx]?.trim() || undefined : undefined

    rows.push({
      service: name || (url ? hostnameFromUrl(url) : undefined) || 'Imported login',
      url,
      username,
      password,
      notes
    })
  }
  return rows
}

/** Quotes a CSV field only when it needs it (contains a comma, quote, or newline). */
function csvField(value: string | undefined): string {
  const v = value ?? ''
  if (/[",\n\r]/.test(v)) {
    return `"${v.replace(/"/g, '""')}"`
  }
  return v
}

/**
 * Builds a CSV in the same shape Chrome/Edge/Brave/Firefox expect for
 * "Import passwords" (header: name,url,username,password,note).
 */
export function loginsToCsv(logins: ExportableLogin[]): string {
  const header = 'name,url,username,password,note'
  const lines = logins.map((l) =>
    [csvField(l.service), csvField(l.url), csvField(l.username), csvField(l.password), csvField(l.notes)].join(',')
  )
  return [header, ...lines].join('\r\n') + '\r\n'
}
