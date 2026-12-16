import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, MessageSquareDashed, PenLine, ReceiptText } from 'lucide-react'
import { CommissionChat } from '../../components/CommissionChat'
import { formatWords } from '../../lib/commission'
import { orderCompactLabel, orderDotTone } from '../../lib/orderStatus'
import { fmtBeijingThread } from '../../lib/time'
import type { CommissionThread, User } from '../../types'

function statusMeta(t: CommissionThread): { label: string; tone: 'teal' | 'warn' | 'mute' } {
  if (!t.order_status) return { label: '沟通中', tone: 'mute' }
  const label = orderCompactLabel(t.order_status)
  const dot = orderDotTone(t.order_status)
  if (dot === 'teal') return { label, tone: 'teal' }
  if (dot === 'warn') return { label, tone: 'warn' }
  return { label, tone: 'mute' }
}

export function MyCommissionsMobile({
  user,
  threads,
  active,
  busy,
  visible,
  commissionHref,
  initialShowChat,
  onSelectThread,
  onUnread,
  onOrderChange,
  onOpenAuth,
}: {
  user: User | null
  threads: CommissionThread[]
  active: CommissionThread | null
  busy: boolean
  visible: boolean
  commissionHref: string
  initialShowChat: boolean
  onSelectThread: (t: CommissionThread) => void
  onUnread: (unread: number, threadId: string) => void
  onOrderChange: (threadId: string, status: string) => void
  onOpenAuth: () => void
}) {
  const [inChat, setInChat] = useState(initialShowChat)

  if (!user) {
    return (
      <div className="m-page">
        <div className="m-card px-5 py-12 text-center">
          <div className="mx-auto mb-3.5 grid h-12 w-12 place-items-center rounded-2xl bg-[rgba(15,110,92,0.1)] text-teal">
            <MessageSquareDashed className="h-6 w-6" strokeWidth={1.8} />
          </div>
          <h1 className="m-0 text-[1.15rem] font-extrabold text-ink">登录后查看约稿对话</h1>
          <p className="mt-2 mb-5 text-[0.82rem] leading-relaxed text-ink-mute">
            下单约稿或向作者咨询后，一对一对话会保存在这里。
            <br />
            尾款支付与文件下载仍在「我的订单」。
          </p>
          <button type="button" className="m-btn-primary px-7" onClick={onOpenAuth}>
            立即登录
          </button>
        </div>
      </div>
    )
  }

  // 视图 B：全屏沉浸式手机聊天页（彻底替代旧的畸形侧边抽屉）
  if (inChat && active) {
    const st = statusMeta(active)
    return (
      <div className="m-chat-shell">
        <div className="m-chat-topbar">
          <button type="button" className="m-back-btn !h-8 !px-2.5" onClick={() => setInChat(false)}>
            <ArrowLeft className="h-4 w-4" strokeWidth={2.2} />
            会话
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.88rem] font-bold text-ink">{active.product_name}</div>
            <div className="truncate font-[family-name:var(--font-mono)] text-[0.68rem] text-ink-mute">
              {active.order_id ? active.order_id : '商品咨询'} · {st.label}
            </div>
          </div>
          {active.order_id ? (
            <Link to={`/orders/${active.order_id}`} className="m-btn-sm soft">
              订单
              <ArrowUpRight className="h-3 w-3" />
            </Link>
          ) : null}
        </div>
        <CommissionChat
          key={active.id}
          threadId={active.id}
          viewer="user"
          active={visible}
          mineAvatar={user.username.slice(0, 1)}
          peerAvatar="匣"
          placeholder="发消息给作者…"
          orderId={active.order_id}
          orderStatus={active.order_status}
          balanceAmount={active.balance_amount}
          deliveryLabel={active.product_name}
          onUnread={onUnread}
          onOrderChange={(status) => onOrderChange(active.id, status)}
          className="min-h-0 flex-1"
        />
      </div>
    )
  }

  // 视图 A：清爽的手机端约稿会话列表页
  return (
    <div className="m-page">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h1 className="m-0 text-[1.28rem] font-extrabold text-ink">我的约稿</h1>
          <p className="mt-0.5 mb-0 text-[0.76rem] text-ink-mute">共 {threads.length} 条对话 · 点击进入聊天</p>
        </div>
        <Link to="/orders" className="m-btn-sm line">
          <ReceiptText className="h-3.5 w-3.5" />
          我的订单
        </Link>
      </div>

      {busy && !threads.length ? (
        <div className="py-16 text-center text-[0.84rem] text-ink-mute">加载中…</div>
      ) : threads.length === 0 ? (
        <div className="m-card px-5 py-12 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-[rgba(15,110,92,0.1)] text-teal">
            <MessageSquareDashed className="h-6 w-6" strokeWidth={1.8} />
          </div>
          <h2 className="m-0 text-[1.05rem] font-extrabold text-ink">还没有约稿对话</h2>
          <p className="mt-2 mb-5 text-[0.8rem] leading-relaxed text-ink-mute">
            下单约稿或点击右下角「联系作者」后，对话会出现在这里。
          </p>
          <Link to={commissionHref} className="m-btn-primary px-6">
            <PenLine className="h-4 w-4" />
            去看看定制约稿
          </Link>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {threads.map((t) => {
            const st = statusMeta(t)
            return (
              <button
                key={t.id}
                type="button"
                className="m-thread-card"
                onClick={() => {
                  onSelectThread(t)
                  setInChat(true)
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <b className="truncate text-[0.94rem] font-extrabold text-ink">{t.product_name}</b>
                  <time className="shrink-0 font-[family-name:var(--font-mono)] text-[0.7rem] text-ink-mute">
                    {fmtBeijingThread(t.last_at)}
                  </time>
                </div>
                <div className="font-[family-name:var(--font-mono)] text-[0.72rem] text-ink-mute">
                  {t.order_id
                    ? `${t.order_id}${t.word_count ? ` · ${formatWords(t.word_count)}` : ''}`
                    : '未下单 · 约稿咨询'}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate text-[0.8rem] text-ink-soft">
                    {t.last_preview || '还没有消息'}
                  </span>
                  {t.unread_user > 0 ? (
                    <span className="cm-unread shrink-0">{t.unread_user}</span>
                  ) : (
                    <span className={`cm-st ${st.tone} shrink-0`}>
                      <i />
                      {st.label}
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
