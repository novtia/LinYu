import { Link } from 'react-router-dom'
import { ArrowLeft, Mail, MessageSquare, PenLine } from 'lucide-react'
import { MarkdownContent } from '../../components/MarkdownContent'
import { PaymentMethodPicker } from '../../components/PaymentMethodPicker'
import {
  GENRE_TAGS,
  MIN_WORDS,
  QUOTE_SAMPLES,
  WORD_PRESETS,
  commissionTotal,
  formatPerK,
  formatWords,
  isCommissionProduct,
} from '../../lib/commission'
import { coverGlyph, formatMoney } from '../../lib/orderDisplay'
import type { Product, ProductTier, PublicPaymentMethod } from '../../types'

const FLOW = [
  { n: '1', title: '沟通设定', desc: '人设、尺度、禁触先聊清楚，不定稿不收费' },
  { n: '2', title: '支付定金', desc: '定金 50% 锁定档期，超时未付自动取消' },
  { n: '3', title: '按章交稿', desc: '大纲确认后动笔，分章交付可随时反馈' },
  { n: '4', title: '支付尾款', desc: '全文交付满意后付尾款，解锁下载' },
] as const

function coverTone(p: Pick<Product, 'cover'>) {
  return /^p[1-6]$/.test(p.cover || '') ? p.cover : 'p1'
}

export function CommissionMobile({
  product,
  serial,
  tiers,
  selectedTier,
  onSelectTier,
  unitRate,
  words,
  wordsOk,
  onApplyWords,
  quote,
  debugMode,
  payment,
  setPayment,
  setPaymentRequired,
  needEmail,
  checkoutEmail,
  setCheckoutEmail,
  buying,
  authLoading,
  ctaLabel,
  payHint,
  onOpenTalk,
  onPayDeposit,
  related,
}: {
  product: Product
  serial: string
  tiers: ProductTier[]
  selectedTier: ProductTier | null
  onSelectTier: (id: number) => void
  unitRate: number
  words: number
  wordsOk: boolean
  onApplyWords: (w: number, ok: boolean) => void
  quote: { total: number; deposit: number; balance: number }
  debugMode: boolean
  payment: PublicPaymentMethod | null
  setPayment: (m: PublicPaymentMethod | null) => void
  setPaymentRequired: (v: boolean) => void
  needEmail: boolean
  checkoutEmail: string
  setCheckoutEmail: (v: string) => void
  buying: boolean
  authLoading: boolean
  ctaLabel: string
  payHint: string
  onOpenTalk: () => void
  onPayDeposit: () => void
  related: Product[]
}) {
  return (
    <div className="m-page">
      <div className="m-back-bar">
        <Link to="/" className="m-back-btn">
          <ArrowLeft className="h-4 w-4" strokeWidth={2.2} />
          返回商城
        </Link>
        <span className="font-[family-name:var(--font-mono)] text-[0.7rem] text-ink-mute">{serial}</span>
      </div>

      {/* 1. 顶部深翠绿约稿横幅 */}
      <section className="m-comm-banner">
        <div className="m-comm-top">
          <span className="m-comm-code">COMMISSION STUDIO</span>
          <span className="m-status-chip">排期开放</span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="m-0 text-[1.35rem] font-extrabold">{product.name}</h1>
          <div className="font-[family-name:var(--font-mono)] text-[1.22rem] font-bold text-mint">
            ¥{unitRate}
            <small className="ml-0.5 font-[family-name:var(--font-body)] text-[0.72rem] font-normal text-white/75">/千字</small>
          </div>
        </div>
        <p className="mt-2.5 mb-3 text-[0.78rem] leading-[1.65] text-white/80">
          先把人设、尺度和禁触说清楚，确认档期后付定金。大纲通过再按章交稿，全文交付后付尾款解锁。
        </p>
        <div className="flex flex-wrap gap-1.5 text-[0.7rem] text-white/90">
          <span className="rounded-md bg-white/12 px-2 py-0.5">按字计价</span>
          <span className="rounded-md bg-white/12 px-2 py-0.5">一对一沟通</span>
          <span className="rounded-md bg-white/12 px-2 py-0.5">按章交稿</span>
          <span className="rounded-md bg-white/12 px-2 py-0.5">尾款解锁</span>
        </div>
      </section>

      {/* 2. 字数计算器 + 下单表单卡片 */}
      <section className="m-card mt-3 p-4">
        {tiers.length > 0 ? (
          <div className="mb-4">
            <div className="mb-2 text-[0.82rem] font-bold text-ink">选择档位</div>
            <div className="grid grid-cols-2 gap-2">
              {tiers.map((t) => {
                const active = selectedTier?.id === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTier(t.id)}
                    className={`rounded-xl border px-3 py-2 text-left ${
                      active ? 'border-teal bg-[rgba(15,110,92,0.07)]' : 'border-[var(--line)] bg-white'
                    }`}
                  >
                    <div className={`truncate text-[0.82rem] font-bold ${active ? 'text-teal' : 'text-ink'}`}>{t.name}</div>
                    <div className="mt-0.5 font-[family-name:var(--font-mono)] text-[0.74rem] text-ink-mute">
                      {formatPerK(t.price)}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        <div className="mb-2 flex items-center justify-between">
          <span className="text-[0.82rem] font-bold text-ink">选择约稿字数</span>
          <span className="text-[0.72rem] text-ink-mute">最少 {MIN_WORDS.toLocaleString('zh-CN')} 字起约</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {WORD_PRESETS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => onApplyWords(w, true)}
              className={`rounded-lg border px-2.5 py-1.5 font-[family-name:var(--font-mono)] text-[0.76rem] font-semibold ${
                words === w
                  ? 'border-teal bg-[rgba(15,110,92,0.09)] text-teal'
                  : 'border-[var(--line)] bg-fog text-ink-soft'
              }`}
            >
              {w.toLocaleString('zh-CN')} 字
            </button>
          ))}
        </div>

        <div className="m-input-box mt-2.5">
          <input
            type="number"
            min={MIN_WORDS}
            step={1000}
            value={words || ''}
            onChange={(e) => {
              const v = Math.floor(Number(e.target.value) || 0)
              onApplyWords(v, v >= MIN_WORDS)
            }}
            className="font-[family-name:var(--font-mono)] !text-[1rem] font-bold"
          />
          <span className="text-[0.76rem] font-semibold text-ink-mute">字（自定义）</span>
        </div>

        {/* 2x2 清晰财务汇总 */}
        <div className="m-sum-grid">
          <div className="m-sum-cell">
            <small>约稿字数</small>
            <b>{wordsOk ? `${words.toLocaleString('zh-CN')} 字` : '—'}</b>
          </div>
          <div className="m-sum-cell">
            <small>预估合计</small>
            <b>{wordsOk ? formatMoney(quote.total) : '—'}</b>
          </div>
          <div className="m-sum-cell em">
            <small>开工定金（50%）</small>
            <b>{wordsOk ? formatMoney(quote.deposit) : '—'}</b>
          </div>
          <div className="m-sum-cell">
            <small>交稿尾款（50%）</small>
            <b>{wordsOk ? formatMoney(quote.balance) : '—'}</b>
          </div>
        </div>

        {!debugMode ? (
          <div className="mt-4 border-t border-[var(--line)] pt-4">
            <div className="mb-2 text-[0.82rem] font-bold text-ink">支付方式（定金）</div>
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
          <div className="mt-4">
            <div className="mb-1.5 text-[0.82rem] font-bold text-ink">收货邮箱</div>
            <div className="m-input-box">
              <Mail className="h-4 w-4 shrink-0 text-ink-mute" />
              <input
                type="email"
                value={checkoutEmail}
                onChange={(e) => setCheckoutEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </div>
          </div>
        ) : null}

        <div className="mt-4 grid grid-cols-[1fr_1.45fr] gap-2.5">
          <button type="button" className="m-btn-secondary" onClick={onOpenTalk}>
            <MessageSquare className="h-4 w-4" strokeWidth={2} />
            先沟通
          </button>
          <button type="button" className="m-btn-primary" disabled={buying || authLoading} onClick={onPayDeposit}>
            <PenLine className="h-4 w-4" strokeWidth={2} />
            {ctaLabel}
          </button>
        </div>
        <p className="mt-2.5 mb-0 text-center text-[0.72rem] text-ink-mute">
          {wordsOk
            ? `${debugMode ? '调试模式将跳过真实支付' : payHint ? `将跳转 ${payHint} 完成支付` : '选择支付方式后跳转收银台'} · ${formatWords(words)} · ${formatPerK(unitRate)}`
            : `最少 ${MIN_WORDS.toLocaleString('zh-CN')} 字起约`}
        </p>
      </section>

      {/* 3. 2x2 约稿流程 */}
      <div className="m-sec-head">
        <h2 className="m-sec-title">约稿流程</h2>
        <span className="m-sec-sub">先付定金开工</span>
      </div>
      <div className="m-steps-2x2">
        {FLOW.map((s) => (
          <div key={s.n} className="m-step-card">
            <span className="m-step-num">{s.n}</span>
            <b>{s.title}</b>
            <p>{s.desc}</p>
          </div>
        ))}
      </div>

      {/* 4. 独立报价示例卡 */}
      <div className="m-sec-head">
        <h2 className="m-sec-title">报价示例</h2>
        <span className="m-sec-sub">QUOTE</span>
      </div>
      <div className="m-quote-box">
        <div className="mb-1.5 font-[family-name:var(--font-mono)] text-[0.68rem] font-bold tracking-[0.12em] text-mint">
          参考字数与总价
        </div>
        {QUOTE_SAMPLES.map((q) => (
          <div key={q.words} className="m-quote-row">
            <span>{q.label}</span>
            <b className="font-[family-name:var(--font-mono)]">{formatMoney(commissionTotal(unitRate, q.words))}</b>
          </div>
        ))}
        <div className="mt-2.5 text-[0.72rem] text-white/65">定金 50% 开工 · {formatPerK(unitRate)}</div>
      </div>

      {/* 5. 约稿说明 */}
      {product.desc ? (
        <section className="m-card mt-4 p-4">
          <div className="mb-2 text-[0.86rem] font-extrabold text-ink">约稿说明</div>
          <div className="text-[0.84rem] leading-[1.7] text-ink-soft">
            <MarkdownContent content={product.desc} />
          </div>
        </section>
      ) : null}

      {/* 6. 题材范围 */}
      <div className="m-sec-head">
        <h2 className="m-sec-title">题材范围</h2>
        <span className="m-sec-sub">点击直接咨询</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {GENRE_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={onOpenTalk}
            className="rounded-full border border-[var(--line)] bg-white px-3 py-1.5 text-[0.78rem] font-medium text-ink-soft"
          >
            {tag}
          </button>
        ))}
      </div>

      {/* 7. 相关作品 */}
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
