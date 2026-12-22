import { Link } from 'react-router-dom'
import { ArrowLeft, Check, Copy, Mail, ShoppingBag } from 'lucide-react'
import { DeliveryFileList } from '../../components/DeliveryFileList'
import { MarkdownContent } from '../../components/MarkdownContent'
import { PaymentMethodPicker } from '../../components/PaymentMethodPicker'
import { QuantityStepper } from '../../components/QuantityStepper'
import { coverGlyph, formatMoney, splitMoney } from '../../lib/orderDisplay'
import { formatPerK, isCommissionProduct } from '../../lib/commission'
import type { Product, ProductFileItem, ProductTier, PublicPaymentMethod } from '../../types'

type OwnedDelivery = {
  orderId: string
  files: ProductFileItem[]
  payload?: string | null
}

function coverTone(p: Pick<Product, 'cover'>) {
  return /^p[1-6]$/.test(p.cover || '') ? p.cover : 'p1'
}

export function ProductDetailMobile({
  product,
  tiers,
  selectedTier,
  ownedTierIds,
  owned,
  selectTier,
  money,
  qty,
  setQuantity,
  lineTotal,
  debugMode,
  isFree,
  payment,
  setPayment,
  setPaymentRequired,
  needEmail,
  checkoutEmail,
  setCheckoutEmail,
  buying,
  buyLabel,
  onBuy,
  onAddCart,
  onCopyPayload,
  onDownloadFile,
  related,
}: {
  product: Product
  tiers: ProductTier[]
  selectedTier: ProductTier | null
  ownedTierIds: Set<number>
  owned: OwnedDelivery | null
  selectTier: (t: ProductTier) => void
  money: { head: string; frac: string }
  qty: number
  setQuantity: (n: number) => void
  lineTotal: number
  debugMode: boolean
  isFree: boolean
  payment: PublicPaymentMethod | null
  setPayment: (m: PublicPaymentMethod | null) => void
  setPaymentRequired: (v: boolean) => void
  needEmail: boolean
  checkoutEmail: string
  setCheckoutEmail: (v: string) => void
  buying: boolean
  buyLabel: string
  onBuy: () => void
  onAddCart: () => void
  onCopyPayload: () => void
  onDownloadFile: (url: string, name: string) => void | Promise<void>
  related: Product[]
}) {
  return (
    <div className="m-page">
      {/* 返回条 */}
      <div className="m-back-bar">
        <Link to="/" className="m-back-btn">
          <ArrowLeft className="h-4 w-4" strokeWidth={2.2} />
          返回商城
        </Link>
        <span className="text-[0.74rem] text-ink-mute">{product.category_name || '数字作品'}</span>
      </div>

      {/* 封面 + 核心信息卡 */}
      <section className="m-card flex gap-3.5 p-3.5">
        <div
          className={`m-cov ${coverTone(product)} ${product.cover_url ? 'has-img' : ''} h-[132px] w-[96px] shrink-0 rounded-[13px]`}
        >
          {product.cover_url ? <img src={product.cover_url} alt="" decoding="async" fetchPriority="high" /> : null}
          {product.cover_url ? null : <span className="m-cov-char text-[2.4rem]">{coverGlyph(product.name)}</span>}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div>
            <span className="inline-flex rounded-md bg-[rgba(15,110,92,0.09)] px-2 py-0.5 text-[0.68rem] font-bold text-teal">
              {product.category_name || '作品'} · 支付即发
            </span>
            <h1 className="mt-1.5 mb-1 text-[1.06rem] leading-[1.34] font-extrabold text-ink">{product.name}</h1>
            <div className="flex flex-wrap gap-1.5 text-[0.68rem] text-ink-mute">
              <span className="rounded bg-fog px-1.5 py-0.5">在线阅读</span>
              <span className="rounded bg-fog px-1.5 py-0.5">原文件下载</span>
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="m-price text-[1.32rem] text-teal">
              ¥{money.head}
              <small>{money.frac}</small>
            </span>
            {qty > 1 && !owned ? (
              <span className="text-[0.74rem] text-ink-mute">小计 {formatMoney(lineTotal)}</span>
            ) : null}
          </div>
        </div>
      </section>

      {/* 套餐选择 */}
      {tiers.length > 0 ? (
        <section className="m-card mt-3 p-4">
          <div className="mb-2.5 text-[0.82rem] font-bold text-ink">选择套餐</div>
          <div className="grid gap-2">
            {tiers.map((t) => {
              const active = selectedTier?.id === t.id
              const hasBought = ownedTierIds.has(t.id)
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => selectTier(t)}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left ${
                    active ? 'border-teal bg-[rgba(15,110,92,0.06)]' : 'border-[var(--line)] bg-white'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`truncate text-[0.86rem] font-bold ${active ? 'text-teal-deep' : 'text-ink'}`}>
                        {t.name}
                      </span>
                      {hasBought ? (
                        <span className="rounded bg-[#e3f2ec] px-1.5 py-0.5 text-[0.64rem] font-bold text-teal">已购</span>
                      ) : null}
                    </div>
                    {t.subtitle ? <div className="mt-0.5 truncate text-[0.72rem] text-ink-mute">{t.subtitle}</div> : null}
                  </div>
                  <span className="m-price shrink-0 text-[0.88rem] text-teal">{t.price === 0 ? '免费' : `¥${t.price}`}</span>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}

      {/* 已拥有 / 下单支付卡 */}
      <section className="m-card mt-3 p-4">
        {owned ? (
          <div>
            <div className="mb-3 flex items-center justify-between rounded-xl bg-[rgba(15,110,92,0.09)] px-3 py-2.5 text-[0.8rem] font-bold text-teal-deep">
              <span className="inline-flex items-center gap-1.5">
                <Check className="h-4 w-4" strokeWidth={2.2} />
                {selectedTier ? `已拥有「${selectedTier.name}」` : '已拥有此作品'}
              </span>
              <Link to={`/orders/${owned.orderId}`} className="underline">
                查看订单
              </Link>
            </div>
            {owned.payload ? (
              <div className="mb-3">
                <div className="max-h-40 overflow-auto rounded-xl border border-[var(--line)] bg-fog px-3.5 py-2.5 text-[0.84rem] leading-relaxed">
                  <MarkdownContent content={owned.payload} />
                </div>
                <button type="button" className="m-btn-sm soft mt-2" onClick={onCopyPayload}>
                  <Copy className="h-3.5 w-3.5" />
                  复制发放内容
                </button>
              </div>
            ) : null}
            {owned.files.length ? <DeliveryFileList variant="slip" files={owned.files} onDownload={onDownloadFile} /> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {!isFree ? (
              <div className="flex items-center justify-between">
                <span className="text-[0.82rem] font-bold text-ink">购买数量</span>
                <QuantityStepper size="sm" value={qty} onChange={setQuantity} />
              </div>
            ) : null}

            {!debugMode && !isFree ? (
              <div>
                <div className="mb-2 text-[0.82rem] font-bold text-ink">支付方式</div>
                <PaymentMethodPicker
                  hideLabel
                  variant="chips"
                  value={payment?.id || null}
                  onChange={setPayment}
                  onAvailabilityChange={setPaymentRequired}
                />
              </div>
            ) : null}

            {needEmail ? (
              <div>
                <div className="mb-1.5 text-[0.82rem] font-bold text-ink">收货邮箱</div>
                <div className="m-input-box">
                  <Mail className="h-4 w-4 shrink-0 text-ink-mute" />
                  <input
                    type="email"
                    value={checkoutEmail}
                    onChange={(e) => setCheckoutEmail(e.target.value)}
                    placeholder="you@example.com（用于发货通知与书架同步）"
                    autoComplete="email"
                  />
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-[1fr_1.35fr] gap-2.5 pt-1">
              <button type="button" className="m-btn-secondary" onClick={onAddCart}>
                <ShoppingBag className="h-4 w-4" strokeWidth={2} />
                加购物车
              </button>
              <button type="button" className="m-btn-primary" disabled={buying} onClick={onBuy}>
                {buyLabel}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 作品简介 */}
      {product.desc ? (
        <section className="m-card mt-3 p-4">
          <div className="mb-2.5 text-[0.86rem] font-extrabold text-ink">作品简介</div>
          <div className="text-[0.86rem] leading-[1.75] text-ink-soft">
            <MarkdownContent content={product.desc} />
          </div>
        </section>
      ) : null}

      {/* 相关作品 */}
      {related.length ? (
        <>
          <div className="m-sec-head">
            <h2 className="m-sec-title">相关作品</h2>
            <Link to="/" className="m-sec-link">
              全部作品 ›
            </Link>
          </div>
          <div className="m-card overflow-hidden">
            {related.map((item) => {
              const comm = isCommissionProduct(item)
              return (
                <Link
                  key={item.id}
                  to={`/product/${item.id}`}
                  className="flex items-center gap-3 border-b border-[var(--line)] px-3.5 py-3 last:border-b-0"
                >
                  <div
                    className={`m-cov ${comm ? 'comm' : coverTone(item)} ${item.cover_url ? 'has-img' : ''} h-14 w-11 shrink-0 rounded-lg`}
                  >
                    {item.cover_url ? <img src={item.cover_url} alt="" loading="lazy" decoding="async" /> : null}
                    {item.cover_url ? null : <span className="m-cov-char text-[1.15rem]">{coverGlyph(item.name)}</span>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[0.86rem] font-bold text-ink">{item.name}</div>
                    <div className="mt-0.5 text-[0.72rem] text-ink-mute">{comm ? '定制约稿' : item.category_name || '作品'}</div>
                  </div>
                  <span className="m-price shrink-0 text-[0.9rem]">
                    {comm ? formatPerK(item.price) : formatMoney(item.price)}
                  </span>
                </Link>
              )
            })}
          </div>
        </>
      ) : null}
    </div>
  )
}
