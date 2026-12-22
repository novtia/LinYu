import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { ArrowRight, FileText, Image as ImageIcon, Info, LockOpen, PackageCheck, Paperclip, Send, Smile } from 'lucide-react'
import { ApiError, api } from '../lib/api'
import { eventMessages, eventThread } from '../lib/chatSocket'
import { formatFileSize } from '../lib/commission'
import { useChatSocket } from '../context/ChatSocketContext'
import { formatMoney } from '../lib/orderDisplay'
import { fmtBeijingClock, fmtBeijingDate, parseServerTime } from '../lib/time'
import { useToast } from '../context/ToastContext'
import { PaymentMethodPicker } from './PaymentMethodPicker'
import type { CheckoutResult, CommissionMessage, CommissionMessagesResult, PublicPaymentMethod } from '../types'

const EMOJIS = ['😀', '😁', '😂', '🥰', '😍', '😘', '🤔', '😅', '😭', '😡', '👍', '👎', '👏', '🙏', '🔥', '✨', '❤️', '🤍', '🌸', '⭐', '🎉', '📌', '✅', '💪', '☕', '🌙', '🎵', '📎']
const RECALL_MS = 10 * 60 * 1000
const FAST_POLL = 3000
const SLOW_POLL = 12000

type PendingFile = { id: string; file: File; preview?: string }

type Props = {
  threadId: string | null
  viewer: 'user' | 'admin'
  active: boolean
  header?: ReactNode
  peerAvatar?: string
  mineAvatar?: string
  placeholder?: string
  className?: string
  orderId?: string | null
  orderStatus?: string | null
  balanceAmount?: number | null
  deliveryLabel?: string | null
  onUnread?: (unread: number, threadId: string) => void
  onOrderChange?: (status: string, meta?: { shipped?: boolean; recalled?: boolean }) => void
}

function chatPath(path: string, viewer: 'user' | 'admin', extra?: Record<string, string | number>) {
  const params = new URLSearchParams()
  params.set('viewer', viewer)
  if (extra) {
    for (const [k, v] of Object.entries(extra)) params.set(k, String(v))
  }
  return `${path}?${params}`
}

function isMine(msg: CommissionMessage, viewer: 'user' | 'admin') {
  return viewer === 'admin' ? msg.role === 'admin' : msg.role === 'user'
}

function parseUtc(iso: string) {
  return parseServerTime(iso) ?? new Date(NaN)
}

function fmtTime(iso: string) {
  return fmtBeijingClock(iso)
}

function fmtDay(iso: string) {
  return fmtBeijingDate(iso)
}

function recallLeft(iso: string, now: number) {
  const left = RECALL_MS - (now - parseUtc(iso).getTime())
  if (left <= 0) return ''
  const m = Math.floor(left / 60000)
  const s = Math.floor((left % 60000) / 1000)
  return `${m}:${String(s).padStart(2, '0')}`
}

function isFollow(curr: CommissionMessage, prev?: CommissionMessage) {
  if (!prev || prev.type === 'system' || curr.type === 'system' || prev.type === 'delivery' || curr.type === 'delivery') return false
  if (prev.recalled_at || curr.recalled_at) return false
  if (prev.role !== curr.role) return false
  return parseUtc(curr.created_at).getTime() - parseUtc(prev.created_at).getTime() < 5 * 60 * 1000
}

function parseDelivery(body: string) {
  try {
    const data = JSON.parse(body) as {
      order_id?: string
      file_count?: number
      balance_amount?: number
      file_names?: string[]
    }
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function DeliveryCard({
  viewer,
  unlocked,
  latest,
  orderId,
  balanceAmount,
  fileCount,
  fileNames,
  label,
  canRecall,
  recalling,
  onUnlocked,
  onRecall,
}: {
  viewer: 'user' | 'admin'
  unlocked: boolean
  latest: boolean
  orderId: string
  balanceAmount: number
  fileCount?: number
  fileNames?: string[]
  label?: string | null
  canRecall?: boolean
  recalling?: boolean
  onUnlocked: () => void
  onRecall?: () => void
}) {
  const { showToast } = useToast()
  const [method, setMethod] = useState<PublicPaymentMethod | null>(null)
  const [paying, setPaying] = useState(false)
  const orderHref = viewer === 'admin' ? `/admin/revenue?order=${encodeURIComponent(orderId)}` : `/orders/${encodeURIComponent(orderId)}`
  const filesHint = fileNames?.length ? fileNames.join('、') : fileCount ? `${fileCount} 个文件` : ''
  const hint = [label, filesHint].filter(Boolean).join(' · ')

  const recallBtn =
    canRecall && onRecall ? (
      <button type="button" className="d-recall" disabled={recalling} onClick={onRecall}>
        {recalling ? '撤回中…' : '撤回发货'}
      </button>
    ) : null

  if (unlocked) {
    return (
      <div className="cm-dlv">
        <span className="d-ico">
          <LockOpen className="h-[17px] w-[17px]" strokeWidth={1.8} />
        </span>
        <b>稿件已解锁</b>
        <p>{hint || '可在订单中下载全文'}</p>
        <Link to={orderHref} className="d-open">
          查看订单下载
          <ArrowRight className="h-[13px] w-[13px]" strokeWidth={1.8} />
        </Link>
      </div>
    )
  }

  if (viewer === 'admin' || !latest) {
    return (
      <div className="cm-dlv">
        <span className="d-ico">
          <PackageCheck className="h-[17px] w-[17px]" strokeWidth={1.8} />
        </span>
        <b>稿件已发货</b>
        <p>{hint || '买家支付尾款后解锁'}</p>
        {recallBtn}
      </div>
    )
  }

  async function pay() {
    if (!method) {
      showToast('请选择支付方式')
      return
    }
    setPaying(true)
    try {
      const res = await api.post<CheckoutResult>(`/api/orders/${encodeURIComponent(orderId)}/pay-balance`, {
        payment_method_id: method.id,
      })
      if (res.pay_url) {
        window.location.href = res.pay_url
        return
      }
      if (res.order.status === 'completed') {
        onUnlocked()
        showToast('尾款已支付，稿件已解锁')
      }
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : '发起尾款支付失败')
    } finally {
      setPaying(false)
    }
  }

  return (
    <div className="cm-dlv">
      <span className="d-ico">
        <PackageCheck className="h-[17px] w-[17px]" strokeWidth={1.8} />
      </span>
      <b>稿件已就绪</b>
      <p>
        {hint ? `${hint}` : '稿件已交付'}
        <br />
        支付尾款 {formatMoney(balanceAmount)} 后解锁下载
      </p>
      <PaymentMethodPicker className="mb-3 text-left" value={method?.id || null} onChange={setMethod} />
      <button type="button" disabled={paying} className="d-pay" onClick={pay}>
        {paying ? '跳转支付中…' : `支付尾款 ${formatMoney(balanceAmount)}`}
      </button>
    </div>
  )
}

function mergeMessages(prev: CommissionMessage[], incoming: CommissionMessage[]) {
  const map = new Map(prev.map((m) => [m.id, m]))
  for (const m of incoming) map.set(m.id, m)
  return [...map.values()].sort((a, b) => a.id - b.id)
}

function AuthImage({ src, alt, className, onClick }: { src: string; alt: string; className?: string; onClick?: () => void }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let alive = true
    let objectUrl = ''
    api
      .blobUrl(src)
      .then((u) => {
        if (!alive) {
          URL.revokeObjectURL(u)
          return
        }
        objectUrl = u
        setUrl(u)
      })
      .catch(() => {})
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src])
  if (!url) return <div className={`bg-transparent ${className || ''}`} />
  return <img src={url} alt={alt} className={className} onClick={onClick} />
}

export function CommissionChat({
  threadId,
  viewer,
  active,
  header,
  peerAvatar = '匣',
  mineAvatar = '我',
  placeholder,
  className = '',
  orderId,
  orderStatus,
  balanceAmount,
  deliveryLabel,
  onUnread,
  onOrderChange,
}: Props) {
  const { showToast } = useToast()
  const { connected, subscribe } = useChatSocket()
  const [messages, setMessages] = useState<CommissionMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<PendingFile[]>([])
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [shipping, setShipping] = useState(false)
  const [recallingId, setRecallingId] = useState<number | null>(null)
  const [shipDraft, setShipDraft] = useState<PendingFile[]>([])
  const [dragover, setDragover] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [localStatus, setLocalStatus] = useState(orderStatus || '')
  const [visible, setVisible] = useState(typeof document === 'undefined' ? true : document.visibilityState === 'visible')
  const listRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const imageRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const shipRef = useRef<HTMLInputElement>(null)
  const onOrderChangeRef = useRef(onOrderChange)
  onOrderChangeRef.current = onOrderChange
  const localStatusRef = useRef(localStatus)
  localStatusRef.current = localStatus
  const emptyStreak = useRef(0)
  const lastId = useRef(0)
  const readyRef = useRef(false)
  const loadingOlder = useRef(false)
  const onUnreadRef = useRef(onUnread)
  const activeRef = useRef(active)
  onUnreadRef.current = onUnread
  activeRef.current = active

  function focused() {
    return activeRef.current && document.visibilityState === 'visible'
  }

  useEffect(() => {
    setLocalStatus(orderStatus || '')
  }, [orderStatus, threadId])

  const prevOrderStatus = useRef(orderStatus)
  useEffect(() => {
    prevOrderStatus.current = orderStatus
  }, [threadId])
  useEffect(() => {
    if (prevOrderStatus.current === 'awaiting_balance' && orderStatus === 'deposit_paid') {
      setMessages((prev) =>
        prev.map((m) =>
          m.type === 'delivery' && !m.recalled_at
            ? { ...m, recalled_at: new Date().toISOString(), can_recall: false, body: '' }
            : m,
        ),
      )
    }
    prevOrderStatus.current = orderStatus
  }, [orderStatus])

  useEffect(() => {
    setShipDraft((prev) => {
      prev.forEach((p) => p.preview && URL.revokeObjectURL(p.preview))
      return []
    })
  }, [threadId])

  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const hasActiveRecall = messages.some(
    (m) => isMine(m, viewer) && !m.recalled_at && RECALL_MS - (Date.now() - parseUtc(m.created_at).getTime()) > 0,
  )
  useEffect(() => {
    if (!hasActiveRecall) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [hasActiveRecall, messages.length])

  const scrollBottom = useCallback((force = false) => {
    const el = listRef.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    if (force || near) el.scrollTop = el.scrollHeight
  }, [])

  useEffect(() => {
    setMessages([])
    setHasMore(false)
    lastId.current = 0
    emptyStreak.current = 0
    readyRef.current = false
    if (!threadId) return
    let alive = true
    api
      .get<CommissionMessagesResult>(
        chatPath(`/api/commission/threads/${threadId}/messages`, viewer, { mark_read: focused() ? 1 : 0 }),
      )
      .then((res) => {
        if (!alive) return
        setMessages(res.messages)
        setHasMore(res.has_more)
        lastId.current = res.messages.at(-1)?.id || 0
        readyRef.current = true
        onUnreadRef.current?.(res.unread, threadId)
        requestAnimationFrame(() => scrollBottom(true))
        if (res.order_status) {
          setLocalStatus(res.order_status)
          localStatusRef.current = res.order_status
        }
      })
      .catch(() => {
        if (alive) {
          setMessages([])
          readyRef.current = true
        }
      })
    return () => {
      alive = false
    }
  }, [threadId, viewer, scrollBottom])

  useEffect(() => {
    if (!threadId) return
    const unreadOf = (thread: { unread_admin: number; unread_user: number }) =>
      viewer === 'admin' ? thread.unread_admin : thread.unread_user

    return subscribe((event) => {
      if (!('thread_id' in event) || event.thread_id !== threadId) return
      const incoming = eventMessages(event, viewer)
      if (incoming.length) {
        setMessages((prev) => {
          const next = mergeMessages(prev, incoming)
          lastId.current = next.at(-1)?.id || lastId.current
          return next
        })
        requestAnimationFrame(() => scrollBottom())
      }
      const thread = eventThread(event)
      if (thread?.order_status && thread.order_status !== localStatusRef.current) {
        localStatusRef.current = thread.order_status
        setLocalStatus(thread.order_status)
        const shipped = incoming.some((m) => m.type === 'delivery' && !m.recalled_at)
        const recalled = event.type === 'recall' && incoming.some((m) => m.type === 'delivery')
        onOrderChangeRef.current?.(thread.order_status, { shipped, recalled })
      }
      if (thread) {
        if (focused()) {
          onUnreadRef.current?.(0, threadId)
          if (event.type === 'message') {
            const mine = incoming.some((m) => isMine(m, viewer))
            if (!mine) {
              api
                .get<CommissionMessagesResult>(
                  chatPath(`/api/commission/threads/${threadId}/messages`, viewer, {
                    mark_read: 1,
                    ...(lastId.current ? { after_id: lastId.current } : {}),
                  }),
                )
                .catch(() => {})
            }
          }
        } else {
          onUnreadRef.current?.(unreadOf(thread), threadId)
        }
      }
    })
  }, [threadId, viewer, subscribe, scrollBottom])

  useEffect(() => {
    if (!threadId || !connected || !readyRef.current || !lastId.current) return
    let alive = true
    api
      .get<CommissionMessagesResult>(
        chatPath(`/api/commission/threads/${threadId}/messages`, viewer, {
          mark_read: focused() ? 1 : 0,
          after_id: lastId.current,
        }),
      )
      .then((res) => {
        if (!alive) return
        onUnreadRef.current?.(res.unread, threadId)
        if (res.order_status && res.order_status !== localStatusRef.current) {
          localStatusRef.current = res.order_status
          setLocalStatus(res.order_status)
          onOrderChangeRef.current?.(res.order_status)
        }
        if (!res.messages.length) return
        setMessages((prev) => {
          const next = mergeMessages(prev, res.messages)
          lastId.current = next.at(-1)?.id || lastId.current
          return next
        })
        requestAnimationFrame(() => scrollBottom())
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [connected, threadId, viewer, scrollBottom])

  useEffect(() => {
    if (!threadId || connected) return
    let timer = 0
    let stopped = false

    const tick = async () => {
      if (stopped) return
      if (document.visibilityState === 'visible' && readyRef.current) {
        try {
          const extra: Record<string, string | number> = { mark_read: focused() ? 1 : 0 }
          if (lastId.current) extra.after_id = lastId.current
          const res = await api.get<CommissionMessagesResult>(
            chatPath(`/api/commission/threads/${threadId}/messages`, viewer, extra),
          )
          if (stopped) return
          onUnreadRef.current?.(res.unread, threadId)
          if (res.order_status && res.order_status !== localStatusRef.current) {
            localStatusRef.current = res.order_status
            setLocalStatus(res.order_status)
            onOrderChangeRef.current?.(res.order_status)
          }
          if (res.messages.length) {
            emptyStreak.current = 0
            setMessages((prev) => {
              const next = mergeMessages(prev, res.messages)
              lastId.current = next.at(-1)?.id || lastId.current
              return next
            })
            requestAnimationFrame(() => scrollBottom())
          } else {
            emptyStreak.current += 1
          }
        } catch {
          emptyStreak.current += 1
        }
      }
      if (!stopped) timer = window.setTimeout(tick, emptyStreak.current >= 2 ? SLOW_POLL : FAST_POLL)
    }

    timer = window.setTimeout(tick, 800)
    const onVis = () => {
      if (document.visibilityState !== 'visible' || stopped) return
      window.clearTimeout(timer)
      void tick()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [threadId, viewer, connected, scrollBottom])

  useEffect(() => {
    if (!threadId || !active || !visible || !readyRef.current) return
    api
      .get<CommissionMessagesResult>(
        chatPath(`/api/commission/threads/${threadId}/messages`, viewer, {
          mark_read: 1,
          ...(lastId.current ? { after_id: lastId.current } : {}),
        }),
      )
      .then((res) => {
        onUnreadRef.current?.(res.unread, threadId)
        if (!res.messages.length) return
        setMessages((prev) => {
          const next = mergeMessages(prev, res.messages)
          lastId.current = next.at(-1)?.id || lastId.current
          return next
        })
        requestAnimationFrame(() => scrollBottom())
      })
      .catch(() => {})
  }, [active, visible, threadId, viewer, scrollBottom])

  async function loadOlder() {
    if (!threadId || !hasMore || loadingOlder.current || !messages.length) return
    loadingOlder.current = true
    const el = listRef.current
    const before = el ? el.scrollHeight - el.scrollTop : 0
    try {
      const res = await api.get<CommissionMessagesResult>(
        chatPath(`/api/commission/threads/${threadId}/messages`, viewer, {
          before_id: messages[0].id,
          mark_read: focused() ? 1 : 0,
        }),
      )
      setMessages((prev) => mergeMessages(res.messages, prev))
      setHasMore(res.has_more)
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before
      })
    } catch {
      /* ignore */
    } finally {
      loadingOlder.current = false
    }
  }

  function growArea() {
    const el = areaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(120, Math.max(40, el.scrollHeight))}px`
  }

  function addFiles(files: FileList | File[]) {
    const next: PendingFile[] = []
    for (const file of Array.from(files)) {
      const item: PendingFile = { id: `${file.name}-${file.size}-${Math.random()}`, file }
      if (file.type.startsWith('image/')) item.preview = URL.createObjectURL(file)
      next.push(item)
    }
    if (next.length) setPending((prev) => [...prev, ...next])
  }

  function dropPending(id: string) {
    setPending((prev) => {
      const hit = prev.find((p) => p.id === id)
      if (hit?.preview) URL.revokeObjectURL(hit.preview)
      return prev.filter((p) => p.id !== id)
    })
  }

  function applyStatus(status?: string | null, meta?: { shipped?: boolean; recalled?: boolean }) {
    if (!status) return
    localStatusRef.current = status
    setLocalStatus(status)
    onOrderChangeRef.current?.(status, meta)
  }

  function openShipPreview(files: FileList | File[]) {
    const next: PendingFile[] = []
    for (const file of Array.from(files)) {
      const item: PendingFile = { id: `${file.name}-${file.size}-${Math.random()}`, file }
      if (file.type.startsWith('image/')) item.preview = URL.createObjectURL(file)
      next.push(item)
    }
    if (!next.length) return
    setShipDraft((prev) => {
      prev.forEach((p) => p.preview && URL.revokeObjectURL(p.preview))
      return next
    })
  }

  function closeShipPreview() {
    setShipDraft((prev) => {
      prev.forEach((p) => p.preview && URL.revokeObjectURL(p.preview))
      return []
    })
  }

  function dropShipDraft(id: string) {
    setShipDraft((prev) => {
      const hit = prev.find((p) => p.id === id)
      if (hit?.preview) URL.revokeObjectURL(hit.preview)
      return prev.filter((p) => p.id !== id)
    })
  }

  async function send() {
    if (!threadId || sending) return
    const body = text.trim()
    const files = pending
    if (!body && !files.length) return
    setSending(true)
    try {
      const created: CommissionMessage[] = []
      for (const item of files) {
        created.push(await api.upload<CommissionMessage>(chatPath(`/api/commission/threads/${threadId}/messages/upload`, viewer), item.file))
      }
      if (body) {
        const isEmoji = [...body].length <= 2 && /\p{Extended_Pictographic}/u.test(body)
        created.push(
          await api.post<CommissionMessage>(chatPath(`/api/commission/threads/${threadId}/messages`, viewer), {
            body,
            type: isEmoji ? 'emoji' : 'text',
          }),
        )
      }
      setMessages((prev) => {
        const next = mergeMessages(prev, created)
        lastId.current = next.at(-1)?.id || lastId.current
        return next
      })
      setText('')
      pending.forEach((p) => p.preview && URL.revokeObjectURL(p.preview))
      setPending([])
      setEmojiOpen(false)
      if (areaRef.current) {
        areaRef.current.style.height = '40px'
      }
      requestAnimationFrame(() => scrollBottom(true))
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : '发送失败')
    } finally {
      setSending(false)
    }
  }

  async function ship(files: FileList | File[]) {
    if (!threadId || shipping) return
    const list = Array.from(files)
    if (!list.length) return
    setShipping(true)
    try {
      const created = await api.uploadMany<CommissionMessage>(
        chatPath(`/api/commission/threads/${threadId}/deliver`, viewer),
        list,
      )
      setMessages((prev) => {
        const next = mergeMessages(prev, [created])
        lastId.current = next.at(-1)?.id || lastId.current
        return next
      })
      setLocalStatus('awaiting_balance')
      applyStatus(created.order_status || 'awaiting_balance', { shipped: true })
      closeShipPreview()
      showToast('已发货，等待买家支付尾款')
      requestAnimationFrame(() => scrollBottom(true))
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : '发货失败')
    } finally {
      setShipping(false)
    }
  }

  async function recall(id: number, isDelivery = false) {
    if (isDelivery && !window.confirm('撤回这次发货？稿件会从订单中移除，买家侧通知会消失。付尾款前可随时撤回。')) return
    setRecallingId(id)
    try {
      const updated = await api.post<CommissionMessage>(chatPath(`/api/commission/messages/${id}/recall`, viewer))
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === id) return updated
          if (isDelivery && updated.order_status === 'deposit_paid' && m.type === 'delivery' && !m.recalled_at) {
            return { ...m, recalled_at: updated.recalled_at || new Date().toISOString(), can_recall: false, body: '' }
          }
          return m
        }),
      )
      if (isDelivery) applyStatus(updated.order_status, { recalled: true })
      showToast(isDelivery ? '已撤回发货' : '已撤回')
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : '撤回失败')
    } finally {
      setRecallingId(null)
    }
  }

  const daySeen = new Set<string>()
  const canShip =
    viewer === 'admin' &&
    !!orderId &&
    (localStatus === 'deposit_paid' ||
      localStatus === 'awaiting_balance' ||
      orderStatus === 'deposit_paid' ||
      orderStatus === 'awaiting_balance')

  return (
    <section
      className={`cm-chat relative ${className} ${dragover ? 'after:absolute after:inset-2 after:z-10 after:grid after:place-items-center after:rounded-xl after:border after:border-dashed after:border-teal after:bg-[rgba(246,249,247,.94)] after:text-[0.9rem] after:font-bold after:text-teal after:content-["松开以加入图片或设定文件"]' : ''}`}
      onDragEnter={(e) => {
        e.preventDefault()
        setDragover(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault()
        setDragover(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragover(false)
        if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files)
      }}
    >
      {header}

      <div
        ref={listRef}
        className="cm-chat-body"
        onScroll={(e) => {
          if (e.currentTarget.scrollTop < 40) loadOlder()
        }}
      >
        {!threadId ? (
          <p className="m-auto text-[0.86rem] text-ink-mute">登录后即可与作者沟通</p>
        ) : !messages.length ? (
          <p className="m-auto text-[0.86rem] text-ink-mute">还没有消息，先说说人设和尺度。</p>
        ) : (
          messages.map((msg, i) => {
            const day = fmtDay(msg.created_at)
            const stamp = daySeen.has(day) || msg.type === 'system' ? null : day
            daySeen.add(day)
            if (msg.type === 'system') {
              return (
                <div key={msg.id} className="contents">
                  {stamp ? <div className="self-center text-[0.72rem] text-ink-mute">{stamp}</div> : null}
                  <div className="cm-sys">
                    <Info className="h-[11px] w-[11px]" strokeWidth={1.8} />
                    {msg.body}
                  </div>
                </div>
              )
            }
            if (msg.type === 'delivery') {
              const meta = parseDelivery(msg.body)
              const cardOrder = orderId || meta.order_id || ''
              const latestDeliveryId = [...messages].reverse().find((m) => m.type === 'delivery' && !m.recalled_at)?.id
              const unlocked = (localStatus || orderStatus) === 'completed'
              return (
                <div key={msg.id} className="contents">
                  {stamp ? <div className="self-center text-[0.72rem] text-ink-mute">{stamp}</div> : null}
                  {msg.recalled_at ? (
                    <div className="cm-sys">已撤回发货</div>
                  ) : (
                    <DeliveryCard
                      viewer={viewer}
                      unlocked={unlocked}
                      latest={msg.id === latestDeliveryId}
                      orderId={cardOrder}
                      balanceAmount={Number(balanceAmount || meta.balance_amount || 0)}
                      fileCount={meta.file_count}
                      fileNames={meta.file_names}
                      label={deliveryLabel}
                      canRecall={viewer === 'admin' && Boolean(msg.can_recall) && !unlocked}
                      recalling={recallingId === msg.id}
                      onUnlocked={() => applyStatus('completed')}
                      onRecall={() => recall(msg.id, true)}
                    />
                  )}
                </div>
              )
            }
            const mine = isMine(msg, viewer)
            const follow = isFollow(msg, messages[i - 1])
            const left = mine && !msg.recalled_at ? recallLeft(msg.created_at, now) : ''
            const showRecall = Boolean(left || (mine && !msg.recalled_at && msg.can_recall))
            return (
              <div key={msg.id} className="contents">
                {stamp ? <div className="self-center text-[0.72rem] text-ink-mute">{stamp}</div> : null}
                <div className={`cm-msg ${mine ? 'mine' : 'peer'}`}>
                  <div className={`m-av ${follow ? 'invisible' : ''}`}>{mine ? mineAvatar : peerAvatar}</div>
                  <div>
                    {msg.recalled_at ? (
                      <div className="text-[0.8rem] text-ink-mute">{mine ? '你撤回了一条消息' : '对方撤回了一条消息'}</div>
                    ) : msg.type === 'image' && msg.file_url ? (
                      <button type="button" className="block border-0 bg-transparent p-0" onClick={() => setLightbox(msg.file_url || null)}>
                        <AuthImage
                          src={msg.file_url}
                          alt={msg.file_name || '图片'}
                          className="block h-auto max-h-[min(70vh,32rem)] w-auto max-w-full cursor-zoom-in rounded-[4px_14px_14px_14px] object-contain"
                        />
                      </button>
                    ) : msg.type === 'file' ? (
                      <button type="button" className="cm-file" onClick={() => msg.file_url && api.download(msg.file_url, msg.file_name || undefined)}>
                        <span className="fb-ico">
                          <FileText className="h-4 w-4" strokeWidth={1.8} />
                        </span>
                        <span>
                          <b>{msg.file_name || '文件'}</b>
                          <small>{formatFileSize(msg.file_size)}</small>
                        </span>
                      </button>
                    ) : (
                      <div className="cm-bubble chat-bubble">{msg.type === 'emoji' ? <span className="text-[1.8rem] leading-none">{msg.body}</span> : msg.body}</div>
                    )}
                    <div className="m-time">
                      <span>{fmtTime(msg.created_at)}</span>
                      {showRecall ? (
                        <button type="button" className="font-bold text-teal" onClick={() => recall(msg.id)}>
                          {left ? `撤回 ${left}` : '撤回'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {emojiOpen ? (
        <div className="cm-emoji">
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              className="h-[30px] text-[1.05rem] hover:bg-fog"
              onClick={() => {
                setText((prev) => prev + e)
                setEmojiOpen(false)
                areaRef.current?.focus()
              }}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}

      {pending.length > 0 ? (
        <div className="cm-pending">
          {pending.map((p) => (
            <div key={p.id} className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-fog px-2 py-1 text-[0.76rem]">
              {p.preview ? <img src={p.preview} alt="" className="h-7 w-7 rounded object-cover" /> : null}
              <span>{p.file.type.startsWith('image/') ? '图片' : p.file.name}</span>
              <button type="button" className="font-bold text-danger" onClick={() => dropPending(p.id)}>
                移除
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="cm-chat-input">
        <button type="button" className="tool" title="表情" onClick={() => setEmojiOpen((v) => !v)}>
          <Smile className="h-[17px] w-[17px]" strokeWidth={1.8} />
        </button>
        <button type="button" className="tool" title="图片" onClick={() => imageRef.current?.click()}>
          <ImageIcon className="h-[17px] w-[17px]" strokeWidth={1.8} />
        </button>
        <button type="button" className="tool" title="文件" onClick={() => fileRef.current?.click()}>
          <Paperclip className="h-[17px] w-[17px]" strokeWidth={1.8} />
        </button>
        <textarea
          ref={areaRef}
          rows={1}
          value={text}
          disabled={!threadId}
          placeholder={placeholder || (viewer === 'admin' ? '回复设定、大纲或样章…' : '写人设、尺度、禁触，或把设定文件拖进来…')}
          onChange={(e) => {
            setText(e.target.value)
            growArea()
          }}
          onPaste={(e) => {
            const item = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'))
            const file = item?.getAsFile()
            if (file) {
              e.preventDefault()
              addFiles([file])
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        {canShip ? (
          <button type="button" disabled={!threadId || shipping || shipDraft.length > 0} className="ship" onClick={() => shipRef.current?.click()}>
            {shipping ? '发货中…' : '发货'}
          </button>
        ) : null}
        <button type="button" disabled={!threadId || sending} className="send" onClick={send}>
          <Send className="h-3.5 w-3.5" strokeWidth={2} />
          {sending ? '发送中…' : '发送'}
        </button>
      </div>

      <input
        ref={imageRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={fileRef}
        type="file"
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={shipRef}
        type="file"
        hidden
        multiple
        onChange={(e) => {
          if (e.target.files) openShipPreview(e.target.files)
          e.target.value = ''
        }}
      />

      {shipDraft.length
        ? createPortal(
            <div
              className="fixed inset-0 z-[120] flex items-center justify-center bg-[rgba(20,32,28,.48)] p-4"
              onClick={shipping ? undefined : closeShipPreview}
            >
              <div
                className="w-full max-w-md overflow-hidden rounded-[18px] border border-[var(--line)] bg-white shadow-[0_24px_60px_-28px_rgba(20,32,28,.55)]"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ship-preview-title"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-[var(--line)] px-[18px] py-3.5">
                  <h3 id="ship-preview-title" className="font-[family-name:var(--font-display)] text-[1.05rem] font-bold">
                    确认发货
                  </h3>
                  <button
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded-lg text-ink-mute hover:bg-paper hover:text-ink"
                    onClick={closeShipPreview}
                    disabled={shipping}
                    aria-label="关闭"
                  >
                    ✕
                  </button>
                </div>
                <div className="grid gap-3 p-[18px]">
                  <p className="m-0 text-[0.82rem] leading-relaxed text-ink-mute">
                    请核对稿件。发送后买家会收到发货通知；付尾款前可随时撤回，尾款到账后订单锁定。
                    {balanceAmount ? ` 尾款 ${formatMoney(balanceAmount)}。` : ''}
                  </p>
                  <ul className="m-0 max-h-[40vh] list-none overflow-auto p-0">
                    {shipDraft.map((p) => (
                      <li key={p.id} className="flex items-center gap-2.5 border-b border-[var(--line)] py-2.5 last:border-b-0">
                        {p.preview ? (
                          <img src={p.preview} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />
                        ) : (
                          <span className="grid h-10 w-10 shrink-0 place-items-center rounded bg-[rgba(15,110,92,.1)] text-teal">
                            <FileText className="h-4 w-4" strokeWidth={1.8} />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <b className="block truncate text-[0.82rem]">{p.file.name}</b>
                          <small className="font-[family-name:var(--font-mono)] text-[0.68rem] text-ink-mute">{formatFileSize(p.file.size)}</small>
                        </span>
                        <button
                          type="button"
                          className="shrink-0 border-0 bg-transparent p-0 text-[0.74rem] font-semibold text-danger"
                          disabled={shipping}
                          onClick={() => dropShipDraft(p.id)}
                        >
                          移除
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      className="inline-flex h-[38px] items-center rounded-[10px] border border-[var(--line-strong)] px-3.5 text-[0.82rem] font-semibold hover:border-ink"
                      disabled={shipping}
                      onClick={closeShipPreview}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-[38px] items-center rounded-[10px] bg-teal px-4 text-[0.84rem] font-bold text-white hover:bg-teal-deep disabled:opacity-60"
                      disabled={shipping || !shipDraft.length}
                      onClick={() => ship(shipDraft.map((p) => p.file))}
                    >
                      {shipping ? '发货中…' : `确认发货（${shipDraft.length}）`}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {lightbox
        ? createPortal(
            <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black" onClick={() => setLightbox(null)}>
              <AuthImage src={lightbox} alt="预览" className="max-h-full max-w-full object-contain" />
            </div>,
            document.body,
          )
        : null}
    </section>
  )
}
