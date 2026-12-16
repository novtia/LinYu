import { api, getToken } from './api'
import { getGuestEmail } from './guestEmail'
import { fmtBeijingClock, fmtBeijingConv, fmtBeijingShort, isBeijingToday, isBeijingYesterday } from './time'

/* ---------------------------------------------------------------- 类型 */

export type ShelfState = 'ready' | 'download' | 'locked' | 'making'
export type ShelfKind = 'text' | 'commission'

export interface ShelfBook {
  id: string
  title: string
  author: string
  kind: ShelfKind
  fmt: string
  state: ShelfState
  order_id: string
  product_id: number
  cover_url?: string | null
  bought_at?: string | null
  words: number
  chapters: number
  due?: number | null
  download_url?: string | null
  started: boolean
  /** 读到的章节序号（从 0 起） */
  ch: number
  ch_title: string
  /** 全书进度 0-100 */
  pct: number
  last_at?: string | null
}

export interface ChapterItem {
  i: number
  title: string
  words: number
}

export interface BookProgress {
  ch: number
  pct: number
  overall: number
  updated_at?: string | null
}

export interface BookMark {
  ch: number
  pct: number
  text: string
  created_at: string
}

export interface BookInfo {
  id: string
  title: string
  author: string
  fmt: string
  kind: ShelfKind
  order_id: string
  product_id: number
  cover_url?: string | null
  download_url: string
  words: number
  chapters: ChapterItem[]
  progress?: BookProgress | null
  bookmarks: BookMark[]
}

export interface ChapterData {
  index: number
  title: string
  words: number
  paragraphs: string[]
}

export interface SearchHit {
  ch: number
  title: string
  snippet: string
  pct: number
}

/* ---------------------------------------------------------------- 接口 */

function withGuestEmail(path: string, emailOverride?: string): string {
  const email = (emailOverride ?? (!getToken() ? getGuestEmail() : '')).trim()
  if (!email) return path
  const sep = path.includes('?') ? '&' : '?'
  return `${path}${sep}email=${encodeURIComponent(email)}`
}

export const readerApi = {
  shelf: (email?: string) =>
    api.get<{ books: ShelfBook[] }>(withGuestEmail('/api/reader/shelf', email)).then((r) => r.books),
  book: (id: string, email?: string) =>
    api.get<BookInfo>(withGuestEmail(`/api/reader/books/${encodeURIComponent(id)}`, email)),
  chapter: (id: string, i: number, email?: string) =>
    api.get<ChapterData>(withGuestEmail(`/api/reader/books/${encodeURIComponent(id)}/chapters/${i}`, email)),
  search: (id: string, q: string, email?: string) =>
    api.get<SearchHit[]>(withGuestEmail(`/api/reader/books/${encodeURIComponent(id)}/search?q=${encodeURIComponent(q)}`, email)),
  saveProgress: (id: string, ch: number, pct: number) =>
    api.put<BookProgress>(`/api/reader/books/${encodeURIComponent(id)}/progress`, { ch, pct }),
  addBookmark: (id: string, ch: number, pct: number, text: string) =>
    api.post<BookMark>(`/api/reader/books/${encodeURIComponent(id)}/bookmarks`, { ch, pct, text }),
  removeBookmark: (id: string, ch: number) =>
    api.delete<{ message: string }>(`/api/reader/books/${encodeURIComponent(id)}/bookmarks/${ch}`),
}

/** 页面关闭 / 切后台时的进度上报：普通请求可能被浏览器取消，用 keepalive。 */
export function saveProgressKeepalive(id: string, ch: number, pct: number) {
  const token = getToken()
  if (!token) return
  try {
    void fetch(`/api/reader/books/${encodeURIComponent(id)}/progress`, {
      method: 'PUT',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ch, pct }),
    })
  } catch {
    /* ignore */
  }
}

/* ---------------------------------------------------------------- 展示 */

/** 没有封面图时，按书的 id 稳定地生成一个色相。 */
export function hueOf(key: string): number {
  let h = 7
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360
  return h
}

export function wordsLabel(words: number): string {
  if (!words) return '—'
  if (words >= 10000) return `${(words / 10000).toFixed(1).replace(/\.0$/, '')} 万字`
  return `${words} 字`
}

export function lastReadLabel(iso?: string | null): string {
  if (!iso) return ''
  const clock = fmtBeijingClock(iso)
  if (isBeijingToday(iso)) return `今天 ${clock}`
  if (isBeijingYesterday(iso)) return `昨天 ${clock}`
  return fmtBeijingConv(iso)
}

export function boughtLabel(iso?: string | null): string {
  if (!iso) return ''
  return fmtBeijingShort(iso).slice(0, 5)
}

export function isReading(b: ShelfBook): boolean {
  return b.state === 'ready' && b.started && b.pct < 100
}

export function readLabel(b: ShelfBook): { text: string; tone: 'teal' | 'warn' | 'mute'; pulse?: boolean } {
  if (b.state === 'making') return { text: '创作中 · 等待作者交稿', tone: 'teal', pulse: true }
  if (b.state === 'locked') return { text: `已交稿 · 待付尾款 ¥${b.due ?? ''}`, tone: 'warn' }
  if (b.state === 'download') return { text: '仅下载 · 无在线阅读', tone: 'mute' }
  if (b.pct >= 100) return { text: '已读完', tone: 'teal' }
  if (!b.started) return { text: '未读', tone: 'mute' }
  return { text: `读至第 ${b.ch + 1} 章 · ${b.pct}%`, tone: 'teal' }
}

/* ---------------------------------------------------------------- 阅读设置（本地） */

export function loadLocal<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw) return { ...fallback, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return fallback
}

export function saveLocal(key: string, value: object) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

/* ---------------------------------------------------------------- 访客浏览器缓存（书架 / 进度 / 书签） */

const SHELF_CACHE_KEY = 'lx-shelf-cache-v1'
const GUEST_PROG_PREFIX = 'lx-guest-prog:'
const GUEST_MARKS_PREFIX = 'lx-guest-marks:'

export interface GuestProgressRecord extends BookProgress {
  ch_title?: string
}

export function loadCachedShelf(scopeKey: string): ShelfBook[] {
  try {
    const raw = localStorage.getItem(`${SHELF_CACHE_KEY}:${scopeKey}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ShelfBook[]) : []
  } catch {
    return []
  }
}

export function saveCachedShelf(scopeKey: string, books: ShelfBook[]) {
  try {
    localStorage.setItem(`${SHELF_CACHE_KEY}:${scopeKey}`, JSON.stringify(books))
  } catch {
    /* ignore */
  }
}

export function loadGuestProgress(fileId: string): GuestProgressRecord | null {
  try {
    const raw = localStorage.getItem(`${GUEST_PROG_PREFIX}${fileId}`)
    if (!raw) return null
    return JSON.parse(raw) as GuestProgressRecord
  } catch {
    return null
  }
}

export function saveGuestProgress(
  fileId: string,
  ch: number,
  pct: number,
  totalChapters: number,
  chTitle?: string,
): GuestProgressRecord {
  const total = Math.max(1, totalChapters)
  const clampedCh = Math.max(0, Math.min(ch, total - 1))
  const clampedPct = Math.max(0, Math.min(100, Math.round(pct)))
  const overall = Math.min(100, Math.round(((clampedCh + clampedPct / 100) / total) * 100))
  const rec: GuestProgressRecord = {
    ch: clampedCh,
    pct: clampedPct,
    overall,
    updated_at: new Date().toISOString(),
    ch_title: chTitle || '',
  }
  try {
    localStorage.setItem(`${GUEST_PROG_PREFIX}${fileId}`, JSON.stringify(rec))
  } catch {
    /* ignore */
  }
  return rec
}

export function loadGuestMarks(fileId: string): BookMark[] {
  try {
    const raw = localStorage.getItem(`${GUEST_MARKS_PREFIX}${fileId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as BookMark[]) : []
  } catch {
    return []
  }
}

export function saveGuestMarks(fileId: string, marks: BookMark[]) {
  try {
    localStorage.setItem(`${GUEST_MARKS_PREFIX}${fileId}`, JSON.stringify(marks))
  } catch {
    /* ignore */
  }
}

export function mergeGuestProgress(books: ShelfBook[]): ShelfBook[] {
  return books.map((b) => {
    if (b.state !== 'ready') return b
    const local = loadGuestProgress(b.id)
    if (!local) return b
    return {
      ...b,
      started: true,
      ch: local.ch,
      pct: local.overall,
      ch_title: local.ch_title || b.ch_title,
      last_at: local.updated_at || b.last_at,
    }
  })
}
