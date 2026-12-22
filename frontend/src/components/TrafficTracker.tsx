import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getToken } from '../lib/api'

const VID_KEY = 'lx_vid'
const SID_KEY = 'lx_sid'
const SID_TS_KEY = 'lx_sid_ts'
const SESSION_TTL_MS = 30 * 60 * 1000

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(12)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${prefix}_${hex}`
}

function getOrCreateVisitorId(): string {
  try {
    const existing = localStorage.getItem(VID_KEY)
    if (existing && existing.length >= 12) return existing
    const next = randomToken('v')
    localStorage.setItem(VID_KEY, next)
    return next
  } catch {
    return ''
  }
}

function getOrTouchSessionId(): string {
  const now = Date.now()
  try {
    const existing = sessionStorage.getItem(SID_KEY)
    const lastTs = Number(sessionStorage.getItem(SID_TS_KEY) || '0')
    if (existing && existing.length >= 12 && lastTs > 0 && now - lastTs < SESSION_TTL_MS) {
      sessionStorage.setItem(SID_TS_KEY, String(now))
      return existing
    }
    const next = randomToken('s')
    sessionStorage.setItem(SID_KEY, next)
    sessionStorage.setItem(SID_TS_KEY, String(now))
    return next
  } catch {
    return ''
  }
}

function readExternalReferrer(): string {
  if (typeof document === 'undefined' || !document.referrer) return ''
  try {
    const refUrl = new URL(document.referrer)
    if (refUrl.hostname === window.location.hostname) return ''
    return document.referrer.slice(0, 512)
  } catch {
    return ''
  }
}

export function TrafficTracker() {
  const loc = useLocation()
  const { user, loading } = useAuth()
  const initialReferrerRef = useRef<string | null>(null)
  const lastSentRef = useRef<{ path: string; ts: number }>({ path: '', ts: 0 })

  if (initialReferrerRef.current === null && typeof window !== 'undefined') {
    initialReferrerRef.current = readExternalReferrer()
  }

  useEffect(() => {
    const path = loc.pathname || '/'
    if (path === '/admin' || path.startsWith('/admin/')) return
    // 若本地存有登录令牌，先等身份解析完毕以准确过滤管理员自身浏览
    if (loading) return
    if (user?.role === 'admin') return

    const now = Date.now()
    if (lastSentRef.current.path === path && now - lastSentRef.current.ts < 3000) {
      return
    }
    lastSentRef.current = { path, ts: now }

    const referrer = initialReferrerRef.current || ''
    // 外部引流来源仅在本次打开页面的首跳记一次，后续站内路由切换不重复计外链
    initialReferrerRef.current = ''

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const token = getToken()
    if (token) headers.Authorization = `Bearer ${token}`

    const payload = {
      path,
      referrer,
      visitor_id: getOrCreateVisitorId(),
      session_id: getOrTouchSessionId(),
      screen_w: typeof window !== 'undefined' ? Math.round(window.innerWidth || 0) : undefined,
    }

    fetch('/api/traffic/hit', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      /* 埋点静默失败，绝不干扰前台交互 */
    })
  }, [loc.pathname, loading, user?.role])

  return null
}
