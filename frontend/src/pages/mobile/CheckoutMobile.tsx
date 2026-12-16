import { Link } from 'react-router-dom'
import { ArrowLeft, Mail } from 'lucide-react'
import { PaymentMethodPicker } from '../../components/PaymentMethodPicker'
import { QuantityStepper } from '../../components/QuantityStepper'
import { cartLineQty, cartLineTotal } from '../../context/CartContext'
import type { CartItem, PublicPaymentMethod } from '../../types'

export function CheckoutMobile({
  pending,
  items,
  total,
  debugMode,
  isFree,
  payment,
  setPayment,
  setPaymentRequired,
  needEmail,
  checkoutEmail,
  setCheckoutEmail,
  submitting,
  authLoading,
  onSetQuantity,
  onRemoveAt,
  onSubmit,
}: {
  pending: CartItem[]
  items: CartItem[]
  total: number
  debugMode: boolean
  isFree: boolean
  payment: PublicPaymentMethod | null
  setPayment: (m: PublicPaymentMethod | null) => void
  setPaymentRequired: (v: boolean) => void
  needEmail: boolean
  checkoutEmail: string
  setCheckoutEmail: (v: string) => void
  submitting: boolean
  authLoading: boolean
  onSetQuantity: (idx: number, qty: number) => void
  onRemoveAt: (idx: number) => void
  onSubmit: () => void
}) {
  return (
    <div className="m-page">
      <div className="m-back-bar">
        <Link to="/" className="m-back-btn">
          <ArrowLeft className="h-4 w-4" strokeWidth={2.2} />
          返回商城
        </Link>
        <span className="text-[0.76rem] font-bold text-ink">购买结算</span>
      </div>

      {/* 商品清单卡片 */}
      <section className="m-card p-4">
        <div className="mb-2.5 text-[0.82rem] font-extrabold text-ink">商品清单 ({pending.length})</div>
        <div className="divide-y divide-[var(--line)]">
          {pending.map((item, i) => {
            const idx = items.indexOf(item)
            const qty = cartLineQty(item)
            return (
              <div key={`${item.id}-${item.tier_id ?? 'base'}-${i}`} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[0.88rem] font-bold text-ink">
                      {item.name}
                      {item.tier_name ? (
                        <span className="ml-1.5 rounded bg-fog px-1.5 py-0.5 text-[0.68rem] font-semibold text-teal">
                          {item.tier_name}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 text-[0.72rem] text-ink-mute">¥{item.price} / 件</div>
                  </div>
                  <span className="m-price shrink-0 text-[0.96rem]">¥{cartLineTotal(item)}</span>
                </div>
                <div className="mt-2.5 flex items-center justify-between">
                  <QuantityStepper size="sm" value={qty} onChange={(next) => onSetQuantity(idx, next)} />
                  <button
                    type="button"
                    className="text-[0.76rem] font-semibold text-danger"
                    onClick={() => onRemoveAt(idx)}
                  >
                    移除
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* 结算卡片 */}
      <section className="m-card mt-3 p-4">
        <div className="mb-3.5 flex items-baseline justify-between border-b border-[var(--line)] pb-3">
          <span className="text-[0.84rem] font-bold text-ink-soft">应付总额</span>
          <span className="m-price text-[1.45rem] text-teal">¥{total}</span>
        </div>

        {debugMode ? (
          <div className="mb-4 rounded-xl bg-[rgba(196,165,116,0.14)] px-3 py-2.5 text-[0.78rem] text-[#8b6b3d]">
            调试模式已开启：将跳过真实支付并直接发货
          </div>
        ) : isFree ? (
          <div className="mb-4 rounded-xl bg-[rgba(15,110,92,0.08)] px-3 py-2.5 text-[0.78rem] text-teal">
            本单免费，确认后将直接发放
          </div>
        ) : (
          <div className="mb-4">
            <div className="mb-2 text-[0.82rem] font-bold text-ink">支付方式</div>
            <PaymentMethodPicker
              hideLabel
              variant="chips"
              value={payment?.id || null}
              onChange={setPayment}
              onAvailabilityChange={setPaymentRequired}
            />
          </div>
        )}

        {needEmail ? (
          <div className="mb-4">
            <div className="mb-1.5 text-[0.82rem] font-bold text-ink">收货邮箱</div>
            <div className="m-input-box">
              <Mail className="h-4 w-4 shrink-0 text-ink-mute" />
              <input
                type="email"
                value={checkoutEmail}
                onChange={(e) => setCheckoutEmail(e.target.value)}
                placeholder="用于发货通知、查单与书架同步"
                required
              />
            </div>
          </div>
        ) : null}

        <button
          type="button"
          disabled={submitting || !pending.length || authLoading}
          onClick={onSubmit}
          className="m-btn-primary w-full"
        >
          {submitting
            ? debugMode || isFree
              ? '处理中…'
              : '正在跳转支付…'
            : debugMode
              ? '调试购买'
              : isFree
                ? '免费领取'
                : `确认支付 ¥${total}`}
        </button>
      </section>
    </div>
  )
}
