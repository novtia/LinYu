import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Inbox, Mail, PenLine, Trash2 } from 'lucide-react'
import {
  ORDER_LIST_FILTERS,
  fmtListTime,
  formatMoney,
  isCommissionOrder,
  isDeadStatus,
  maskEmail,
  orderCovers,
  orderSubtitle,
  orderTitle,
  ticketToneClass,
  type OrderListFilter,
} from '../../lib/orderDisplay'
import { orderCompactLabel } from '../../lib/orderStatus'
import type { Order, User } from '../../types'

export function OrdersListMobile({
  user,
  isGuest,
  showLookup,
  searched,
  email,
  setEmail,
  onSearchEmail,
  onResetSearch,
  onOpenAuth,
  counts,
  filter,
  setFilter,
  busy,
  orders,
  visible,
  deletingId,
  onDeleteOrder,
}: {
  user: User | null
  isGuest: boolean
  showLookup: boolean
  searched: boolean
  email: string
  setEmail: (v: string) => void
  onSearchEmail: (e: FormEvent) => void
  onResetSearch: () => void
  onOpenAuth: () => void
  counts: { all: number; pending: number; doing: number; done: number }
  filter: OrderListFilter
  setFilter: (f: OrderListFilter) => void
  busy: boolean
  orders: Order[]
  visible: Order[]
  deletingId: string
  onDeleteOrder: (id: string) => void
}) {
  return (
    <div className="m-page">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <div>
          <h1 className="m-0 text-[1.28rem] font-extrabold text-ink">我的订单</h1>
          <p className="mt-0.5 mb-0 text-[0.76rem] text-ink-mute">
            {showLookup ? '输入购书邮箱查找订单与发货内容' : `共 ${counts.all} 笔订单`}
          </p>
        </div>
        {isGuest && searched ? (
          <button type="button" className="m-btn-sm soft" onClick={onResetSearch}>
            更换邮箱
          </button>
        ) : null}
      </div>

      {showLookup ? (
        <div className="m-card px-5 py-9 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-[rgba(15,110,92,0.1)] text-teal">
            <Mail className="h-5 w-5" strokeWidth={2} />
          </div>
          <h2 className="m-0 text-[1.08rem] font-extrabold text-ink">查找我的订单</h2>
          <p className="mt-2 mb-5 text-[0.8rem] leading-relaxed text-ink-mute">
            输入购买时填写的邮箱，即可查看订单与发放内容。
          </p>
          <form onSubmit={onSearchEmail} className="flex flex-col gap-2.5 text-left">
            <div className="m-input-box">
              <Mail className="h-4 w-4 shrink-0 text-ink-mute" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
              />
            </div>
            <button type="submit" disabled={busy} className="m-btn-primary w-full">
              {busy ? '查询中…' : '查询订单'}
            </button>
          </form>
          <div className="mt-4 text-[0.78rem] text-ink-mute">
            已有账号？
            <button type="button" className="ml-1 font-bold text-teal" onClick={onOpenAuth}>
              立即登录
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="m-pills">
            {ORDER_LIST_FILTERS.map((tab) => {
              const n = counts[tab.id]
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`m-pill ${filter === tab.id ? 'on' : ''}`}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                  <small>{n}</small>
                </button>
              )
            })}
          </div>

          {isGuest && searched ? (
            <div className="mt-1 mb-2 text-[0.74rem] text-ink-mute">
              当前查询邮箱：<b className="font-[family-name:var(--font-mono)] text-ink-soft">{maskEmail(email)}</b>
            </div>
          ) : null}

          {busy ? (
            <div className="py-16 text-center text-[0.84rem] text-ink-mute">加载中…</div>
          ) : !visible.length ? (
            <div className="m-card mt-2 px-5 py-12 text-center">
              <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-fog text-ink-mute">
                <Inbox className="h-5 w-5" />
              </div>
              <p className="mb-3 text-[0.84rem] text-ink-mute">{orders.length ? '该状态下暂无订单' : '暂无订单'}</p>
              <Link to="/" className="m-btn-sm teal">
                去商城逛逛
              </Link>
            </div>
          ) : (
            <div className="mt-2 flex flex-col gap-3">
              {visible.map((o) => {
                const dead = isDeadStatus(o.status)
                const comm = isCommissionOrder(o)
                const cov = orderCovers(o)[0]
                const canDelete =
                  user?.role === 'admin' || o.status === 'pending' || o.status === 'failed' || o.status === 'cancelled'
                return (
                  <Link
                    key={o.id}
                    to={`/orders/${o.id}`}
                    className={`m-card block p-3.5 ${dead ? 'opacity-70' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-[family-name:var(--font-mono)] text-[0.72rem] text-ink-mute">
                          {o.id}
                        </span>
                        {comm ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[rgba(15,110,92,0.1)] px-1.5 py-0.5 text-[0.64rem] font-bold text-teal">
                            <PenLine className="h-2.5 w-2.5" />
                            约稿
                          </span>
                        ) : null}
                      </div>
                      <span className={`shrink-0 text-[0.74rem] font-bold ${ticketToneClass(o.status)}`}>
                        {orderCompactLabel(o.status)}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 py-3">
                      {cov ? (
                        <div className={`m-cov ${cov.tone} h-14 w-11 shrink-0 rounded-lg`}>
                          <span className="m-cov-char text-[1.15rem]">{cov.glyph}</span>
                        </div>
                      ) : null}
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-[0.9rem] font-bold leading-snug text-ink">
                          {orderTitle(o)}
                        </div>
                        <div className="mt-1 truncate text-[0.72rem] text-ink-mute">
                          {orderSubtitle(o)} · {fmtListTime(o.created_at)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5">
                      <span className="m-price text-[1rem]">{formatMoney(o.total)}</span>
                      <div className="flex items-center gap-2">
                        {canDelete ? (
                          <button
                            type="button"
                            disabled={deletingId === o.id}
                            className="m-btn-sm danger !h-7 !px-2 !text-[0.7rem]"
                            onClick={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              onDeleteOrder(o.id)
                            }}
                          >
                            <Trash2 className="h-3 w-3" />
                            删除
                          </button>
                        ) : null}
                        <span className="inline-flex items-center gap-0.5 text-[0.76rem] font-bold text-teal">
                          查看详情
                          <ChevronRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
