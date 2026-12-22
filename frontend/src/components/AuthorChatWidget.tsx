import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ArrowUpRight, ChevronLeft, ListFilter, LogIn, MessageCircle, PenLine, X } from 'lucide-react'
import { ApiError, api } from '../lib/api'
import { eventThread, upsertThread } from '../lib/chatSocket'
import { formatWords, isCommissionProduct } from '../lib/commission'
import { orderCompactLabel, orderDotTone } from '../lib/orderStatus'
import { fmtBeijingThread } from '../lib/time'
import { useAuth } from '../context/AuthContext'
import { useAuthorChat } from '../context/AuthorChatContext'
import { useChatSocket } from '../context/ChatSocketContext'
import { useToast } from '../context/ToastContext'
import type { CommissionThread, CommissionThreadList, Product } from '../types'

const CommissionChat = lazy(() => import('./CommissionChat').then((m) => ({ default: m.CommissionChat })))

function statusMeta(t: CommissionThread): { label: string; tone: 'teal' | 'warn' | 'mute' } {
  if (!t.order_status) return { label: '沟通中', tone: 'mute' }
  const label = orderCompactLabel(t.order_status)
  const dot = orderDotTone(t.order_status)
  if (dot === 'teal') return { label, tone: 'teal' }
  if (dot === 'warn') return { label, tone: 'warn' }
  return { label, tone: 'mute' }
}

export function AuthorChatWidget() {
  const { pathname } = useLocation()
  const { user, loading: authLoading, publicSettings, openAuth } = useAuth()
  const { open, target, closeAuthorChat, toggleAuthorChat } = useAuthorChat()
  const { unreadUser, subscribe } = useChatSocket()
  const { showToast } = useToast()

  const [threads, setThreads] = useState<CommissionThread[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [showList, setShowList] = useState(false)
  const [loading, setLoading] = useState(false)
  const [commissionProductId, setCommissionProductId] = useState<number | null>(null)

  const brand = publicSettings?.name || '领匣'
  const hideOnCurrentRoute = pathname.startsWith('/commissions')

  useEffect(() => {
    if (hideOnCurrentRoute && open) {
      closeAuthorChat()
    }
  }, [hideOnCurrentRoute, open, closeAuthorChat])

  // Escape key to close floating chat
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAuthorChat()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, closeAuthorChat])

  // Lock body scroll on mobile when chat sheet is open (deferred past first animation frame)
  useEffect(() => {
    if (!open) return
    const mq = window.matchMedia('(max-width: 640px)')
    if (!mq.matches) return
    let prev: string | null = null
    const raf = requestAnimationFrame(() => {
      prev = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    })
    return () => {
      cancelAnimationFrame(raf)
      if (prev !== null) document.body.style.overflow = prev
    }
  }, [open])

  // Subscribe to realtime thread updates
  useEffect(() => {
    if (!user) return
    return subscribe((event) => {
      const thread = eventThread(event)
      if (!thread || thread.user_id !== user.id) return
      setThreads((prev) => upsertThread(prev, thread))
    })
  }, [user, subscribe])

  const ensureDefaultCommissionId = useCallback(async () => {
    if (commissionProductId != null) return commissionProductId
    try {
      const list = await api.get<Product[]>('/api/products')
      const hit = list.find(isCommissionProduct)
      if (hit) {
        setCommissionProductId(hit.id)
        return hit.id
      }
    } catch {
      // ignore
    }
    return null
  }, [commissionProductId])

  // Load threads and resolve target when widget opens
  useEffect(() => {
    if (!open || !user) return
    let alive = true
    setLoading(true)
    setShowList(false)

    ;(async () => {
      try {
        const res = await api.get<CommissionThreadList>('/api/commission/threads/mine')
        if (!alive) return
        let items = res.items
        setThreads(items)

        if (target?.productId != null) {
          const t = await api.get<CommissionThread>(`/api/commission/threads/mine/product/${target.productId}`)
          if (!alive) return
          setThreads((prev) => upsertThread(prev, t))
          setActiveId(t.id)
          return
        }

        if (target?.orderId) {
          const hit = items.find((x) => x.order_id === target.orderId)
          if (hit) {
            setActiveId(hit.id)
            return
          }
          const t = await api.get<CommissionThread>(`/api/commission/threads/mine/${encodeURIComponent(target.orderId)}`)
          if (!alive) return
          setThreads((prev) => upsertThread(prev, t))
          setActiveId(t.id)
          return
        }

        if (target?.threadId) {
          const hit = items.find((x) => x.id === target.threadId)
          if (hit) {
            setActiveId(hit.id)
            return
          }
        }

        if (items.length > 0) {
          setActiveId((cur) => (cur && items.some((x) => x.id === cur) ? cur : items[0].id))
          return
        }

        // No existing threads yet: auto-open default commission product thread
        const defaultPid = await ensureDefaultCommissionId()
        if (!alive || defaultPid == null) return
        const t = await api.get<CommissionThread>(`/api/commission/threads/mine/product/${defaultPid}`)
        if (!alive) return
        setThreads((prev) => upsertThread(prev, t))
        setActiveId(t.id)
      } catch (e) {
        if (alive) showToast(e instanceof ApiError ? e.message : '无法加载作者对话')
      } finally {
        if (alive) setLoading(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [open, user, target, ensureDefaultCommissionId, showToast])

  // Reset local threads on logout
  useEffect(() => {
    if (!user) {
      setThreads([])
      setActiveId(null)
    }
  }, [user])

  const active = useMemo(() => threads.find((t) => t.id === activeId) || null, [threads, activeId])
  const activeStatus = active ? statusMeta(active) : null

  const applyUnread = useCallback((unread: number, threadId: string) => {
    setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, unread_user: unread } : t)))
  }, [])

  if (hideOnCurrentRoute) return null

  return (
    <>
      {/* Mobile backdrop mask when open */}
      {open ? <div className="acw-mask" onClick={closeAuthorChat} aria-hidden /> : null}

      {/* Floating Chat Panel (PC: bottom-right popover, PE: bottom sheet) */}
      {open ? (
        <section className="acw-panel" role="dialog" aria-label="联系作者">
          {!user ? (
            <div className="acw-panel-inner">
              <div className="acw-head">
                <span className="acw-av">{brand.slice(0, 1)}</span>
                <div className="acw-head-meta">
                  <b>联系作者 · {brand}</b>
                  <small>约稿咨询 / 档期沟通 / 订单答疑</small>
                </div>
                <button type="button" className="acw-icon-btn" onClick={closeAuthorChat} aria-label="关闭">
                  <X className="h-[17px] w-[17px]" strokeWidth={2} />
                </button>
              </div>
              <div className="acw-guest">
                <span className="acw-guest-ico">
                  <MessageCircle className="h-6 w-6" strokeWidth={1.8} />
                </span>
                <h3>登录后与作者一对一沟通</h3>
                <p>支持发送文字、参考图与文档，约稿设定、档期确认与交稿进度都会自动保存。</p>
                <button
                  type="button"
                  className="acw-login-btn"
                  disabled={authLoading}
                  onClick={() => openAuth('login')}
                >
                  <LogIn className="h-4 w-4" strokeWidth={2} />
                  立即登录开始对话
                </button>
              </div>
            </div>
          ) : showList ? (
            <div className="acw-panel-inner">
              <div className="acw-head">
                <button type="button" className="acw-icon-btn" onClick={() => setShowList(false)} aria-label="返回对话">
                  <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={2} />
                </button>
                <div className="acw-head-meta">
                  <b>全部会话 ({threads.length})</b>
                  <small>点击切换对话</small>
                </div>
                <Link to="/commissions" className="acw-full-link" onClick={closeAuthorChat}>
                  完整页
                  <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2} />
                </Link>
                <button type="button" className="acw-icon-btn" onClick={closeAuthorChat} aria-label="关闭">
                  <X className="h-[17px] w-[17px]" strokeWidth={2} />
                </button>
              </div>
              <div className="acw-thread-list">
                {threads.map((t) => {
                  const st = statusMeta(t)
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`cm-th ${t.id === activeId ? 'on' : ''}`}
                      onClick={() => {
                        setActiveId(t.id)
                        setShowList(false)
                        setThreads((prev) => prev.map((x) => (x.id === t.id ? { ...x, unread_user: 0 } : x)))
                      }}
                    >
                      <div className="cm-th-top">
                        <b>{t.product_name}</b>
                        <time>{fmtBeijingThread(t.last_at)}</time>
                      </div>
                      <span className="cm-th-order">
                        {t.order_id
                          ? `${t.order_id}${t.word_count ? ` · ${formatWords(t.word_count)}` : ''}`
                          : '未下单 · 约稿咨询'}
                      </span>
                      <div className="cm-th-bottom">
                        <span className="pv">{t.last_preview || '还没有消息'}</span>
                        {t.unread_user > 0 ? (
                          <span className="cm-unread">{t.unread_user}</span>
                        ) : (
                          <span className={`cm-st ${st.tone}`}>
                            <i />
                            {st.label}
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : loading && !active ? (
            <div className="acw-panel-inner">
              <div className="acw-head">
                <span className="acw-av">{brand.slice(0, 1)}</span>
                <div className="acw-head-meta">
                  <b>联系作者 · {brand}</b>
                  <small>正在连接会话…</small>
                </div>
                <button type="button" className="acw-icon-btn" onClick={closeAuthorChat} aria-label="关闭">
                  <X className="h-[17px] w-[17px]" strokeWidth={2} />
                </button>
              </div>
              <div className="acw-empty">正在加载对话…</div>
            </div>
          ) : !active ? (
            <div className="acw-panel-inner">
              <div className="acw-head">
                <span className="acw-av">{brand.slice(0, 1)}</span>
                <div className="acw-head-meta">
                  <b>联系作者 · {brand}</b>
                  <small>暂无可发起的约稿会话</small>
                </div>
                <button type="button" className="acw-icon-btn" onClick={closeAuthorChat} aria-label="关闭">
                  <X className="h-[17px] w-[17px]" strokeWidth={2} />
                </button>
              </div>
              <div className="acw-guest">
                <span className="acw-guest-ico">
                  <PenLine className="h-6 w-6" strokeWidth={1.8} />
                </span>
                <h3>还没有约稿对话</h3>
                <p>前往商城选择定制约稿项目后，即可随时在这里与作者沟通。</p>
                <Link to="/#commission" className="acw-login-btn" onClick={closeAuthorChat}>
                  去看看约稿项目
                </Link>
              </div>
            </div>
          ) : (
            <Suspense fallback={<div className="acw-empty">正在加载对话…</div>}>
              <CommissionChat
                key={active.id}
                threadId={active.id}
                viewer="user"
                active={open && !showList}
                className="acw-chat"
                peerAvatar={brand.slice(0, 1)}
                mineAvatar={(user.username || user.email || '我').slice(0, 1)}
                placeholder="发消息给作者…"
                orderId={active.order_id}
                orderStatus={active.order_status}
                balanceAmount={active.balance_amount}
                deliveryLabel={active.word_count ? `${active.product_name} · ${formatWords(active.word_count)}` : active.product_name}
                onUnread={applyUnread}
                onOrderChange={(status) =>
                  setThreads((prev) => prev.map((t) => (t.id === active.id ? { ...t, order_status: status } : t)))
                }
                header={
                  <div className="acw-head">
                    <span className="acw-av">{brand.slice(0, 1)}</span>
                    <div className="acw-head-meta">
                      <b>{active.product_name}</b>
                      <small>
                        {active.order_id ? active.order_id : `${brand} · 在线沟通`}
                        {activeStatus ? ` · ${activeStatus.label}` : ''}
                      </small>
                    </div>
                    {threads.length > 1 ? (
                      <button
                        type="button"
                        className="acw-icon-btn"
                        onClick={() => setShowList(true)}
                        title="切换会话"
                        aria-label="切换会话"
                      >
                        <ListFilter className="h-[16px] w-[16px]" strokeWidth={2} />
                      </button>
                    ) : null}
                    <Link
                      to={active.order_id ? `/commissions?order=${encodeURIComponent(active.order_id)}` : `/commissions?thread=${encodeURIComponent(active.id)}`}
                      className="acw-icon-btn"
                      title="在完整页面打开"
                      aria-label="在完整页面打开"
                      onClick={closeAuthorChat}
                    >
                      <ArrowUpRight className="h-[16px] w-[16px]" strokeWidth={2} />
                    </Link>
                    <button type="button" className="acw-icon-btn" onClick={closeAuthorChat} aria-label="关闭">
                      <X className="h-[17px] w-[17px]" strokeWidth={2} />
                    </button>
                  </div>
                }
              />
            </Suspense>
          )}
        </section>
      ) : null}

      {/* Global Floating Contact Author Button (PC & PE) */}
      <button
        type="button"
        className={`acw-fab ${open ? 'is-open' : ''}`}
        onClick={toggleAuthorChat}
        aria-label={open ? '收起作者对话' : '联系作者'}
        aria-expanded={open}
      >
        <span className="acw-fab-ico">
          {open ? <X className="h-[20px] w-[20px]" strokeWidth={2.2} /> : <MessageCircle className="h-[20px] w-[20px]" strokeWidth={2} />}
        </span>
        <span className="acw-fab-label">{open ? '收起对话' : '联系作者'}</span>
        {!open && unreadUser > 0 ? (
          <span className="acw-fab-badge">{unreadUser > 99 ? '99+' : unreadUser}</span>
        ) : !open ? (
          <span className="acw-fab-dot" aria-hidden />
        ) : null}
      </button>
    </>
  )
}
