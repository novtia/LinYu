import { Link } from 'react-router-dom'
import { BookOpen, Megaphone, PenLine, Plus, Star } from 'lucide-react'
import { isCommissionProduct } from '../../lib/commission'
import { coverGlyph, splitMoney } from '../../lib/orderDisplay'
import type { Category, Product } from '../../types'

type ShopFilter = 'all' | 'commission' | number

function coverTone(p: Product) {
  return /^p[1-6]$/.test(p.cover || '') ? p.cover : 'p1'
}

export function ShopMobile({
  products,
  categories,
  filter,
  setFilter,
  loaded,
  commissionProduct,
  featuredProduct,
  gridProducts,
  counts,
  hasCommissionCategory,
  notice,
  brand,
  onAdd,
}: {
  products: Product[]
  categories: Category[]
  filter: ShopFilter
  setFilter: (f: ShopFilter) => void
  loaded: boolean
  commissionProduct: Product | null
  featuredProduct: Product | null
  gridProducts: Product[]
  counts: { all: number; commission: number; byCat: Record<number, number> }
  hasCommissionCategory: boolean
  notice?: string
  brand: string
  onAdd: (p: Product) => void
}) {
  return (
    <div className="m-page">
      {/* 1. 精炼 Hero 卡片 */}
      <section className="m-hero">
        <div className="m-hero-kicker">DIGITAL FICTION STORE</div>
        <h1>
          好故事，
          <br />
          装进<span>匣子</span>带走。
        </h1>
        <p>完结长篇、短篇合集与定制约稿。支付成功即刻发货，发放内容仅你可见，随时在订单中重新下载。</p>
        <div className="m-hero-btns">
          <a href="#m-catalog" className="m-btn-primary">
            <BookOpen className="h-4 w-4" strokeWidth={2} />
            选购作品
          </a>
          {commissionProduct ? (
            <Link to={`/product/${commissionProduct.id}`} className="m-btn-secondary">
              <PenLine className="h-4 w-4" strokeWidth={2} />
              定制约稿
            </Link>
          ) : (
            <Link to="/shelf" className="m-btn-secondary">
              我的书架
            </Link>
          )}
        </div>
        <div className="m-hero-stats">
          <div className="m-stat">
            <b>{products.length}</b>
            <span>在售作品</span>
          </div>
          <div className="m-stat">
            <b>{commissionProduct ? '50%' : '隐私'}</b>
            <span>{commissionProduct ? '约稿定金' : '仅买家可见'}</span>
          </div>
          <div className="m-stat">
            <b className="zh">即发</b>
            <span>支付成功发货</span>
          </div>
        </div>
      </section>

      {/* 2. 公告条 */}
      {notice ? (
        <div className="m-notice">
          <Megaphone className="h-4 w-4 shrink-0 text-teal" strokeWidth={2} />
          <span className="m-notice-tag">公告</span>
          <p>{notice}</p>
        </div>
      ) : null}

      {/* 3. 本周主推（独立区块，绝不破坏下方 2 列网格） */}
      {filter === 'all' && featuredProduct ? (
        <>
          <div className="m-sec-head">
            <h2 className="m-sec-title">本周主推</h2>
            <span className="m-sec-sub">EDITOR&apos;S PICK</span>
          </div>
          <article className="m-feat-card">
            <Link
              to={`/product/${featuredProduct.id}`}
              className={`m-cov ${coverTone(featuredProduct)} ${featuredProduct.cover_url ? 'has-img' : ''} m-feat-cov`}
            >
              {featuredProduct.cover_url ? <img src={featuredProduct.cover_url} alt="" /> : null}
              <span className="m-feat-badge">
                <Star className="h-2.5 w-2.5" strokeWidth={2.2} />
                主推
              </span>
              {featuredProduct.cover_url ? null : (
                <span className="m-cov-char">{coverGlyph(featuredProduct.name)}</span>
              )}
            </Link>
            <div className="m-feat-body">
              <div>
                <div className="m-feat-kicker">
                  {featuredProduct.category_name || '作品'} · 支付即发
                </div>
                <Link to={`/product/${featuredProduct.id}`}>
                  <h3 className="m-feat-title">{featuredProduct.name}</h3>
                </Link>
                <p className="m-feat-desc">
                  {featuredProduct.desc || '支付成功后自动发货，支持在线书架同步阅读。'}
                </p>
              </div>
              <div className="m-feat-foot">
                <span className="m-price" style={{ fontSize: '1.08rem' }}>
                  ¥{splitMoney(featuredProduct.price).head}
                  <small>{splitMoney(featuredProduct.price).frac}</small>
                </span>
                {(featuredProduct.tiers || []).length > 1 ? (
                  <Link to={`/product/${featuredProduct.id}`} className="m-btn-sm teal">
                    选套餐
                  </Link>
                ) : (
                  <button type="button" className="m-btn-sm teal" onClick={() => onAdd(featuredProduct)}>
                    <Plus className="h-3.5 w-3.5" strokeWidth={2.2} />
                    加购
                  </button>
                )}
              </div>
            </div>
          </article>
        </>
      ) : null}

      {/* 4. 全部作品（分类胶囊 + 严格 2 列网格） */}
      <div className="m-sec-head" id="m-catalog">
        <h2 className="m-sec-title">全部作品</h2>
        <span className="m-sec-sub">{gridProducts.length + (filter === 'all' && featuredProduct ? 1 : 0)} 件在售</span>
      </div>

      <div className="m-pills" role="tablist" aria-label="商品分类">
        <button type="button" className={`m-pill ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>
          全部 <small>{counts.all}</small>
        </button>
        {categories.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`m-pill ${filter === c.id ? 'on' : ''}`}
            onClick={() => setFilter(c.id)}
          >
            {c.name} <small>{counts.byCat[c.id] || 0}</small>
          </button>
        ))}
        {counts.commission && !hasCommissionCategory ? (
          <button
            type="button"
            className={`m-pill ${filter === 'commission' ? 'on' : ''}`}
            onClick={() => setFilter('commission')}
          >
            约稿 <small>{counts.commission}</small>
          </button>
        ) : null}
      </div>

      {gridProducts.length ? (
        <div className="m-grid-2">
          {gridProducts.map((p) => {
            const comm = isCommissionProduct(p)
            const multi = (p.tiers || []).length > 1
            const money = splitMoney(p.price)
            const tag = comm ? '定制约稿' : p.category_name || '作品'
            return (
              <article key={p.id} className="m-pcard">
                <Link
                  to={`/product/${p.id}`}
                  className={`m-cov ${comm ? 'comm' : coverTone(p)} ${p.cover_url ? 'has-img' : ''} m-pcard-cov`}
                >
                  {p.cover_url ? <img src={p.cover_url} alt="" /> : null}
                  {comm ? (
                    <PenLine className="relative z-[1] h-7 w-7 text-mint" strokeWidth={1.7} />
                  ) : p.cover_url ? null : (
                    <span className="m-cov-char">{coverGlyph(p.name)}</span>
                  )}
                  <span className="m-pcard-tag">{tag}</span>
                </Link>
                <div className="m-pcard-body">
                  <div>
                    <Link to={`/product/${p.id}`}>
                      <h3 className="m-pcard-title">{p.name}</h3>
                    </Link>
                    <div className="m-pcard-meta">{comm ? '按字计价 · 定金50%' : '支付即发 · 永久保存'}</div>
                  </div>
                  <div className="m-pcard-foot">
                    <span className="m-price" style={{ fontSize: '0.96rem' }}>
                      ¥{money.head}
                      <small>
                        {money.frac}
                        {comm ? '/k' : ''}
                      </small>
                    </span>
                    {comm ? (
                      <Link to={`/product/${p.id}`} className="m-btn-sm teal">
                        约稿
                      </Link>
                    ) : multi ? (
                      <Link to={`/product/${p.id}`} className="m-btn-sm soft">
                        选套餐
                      </Link>
                    ) : (
                      <button type="button" className="m-btn-sm teal" onClick={() => onAdd(p)}>
                        <Plus className="h-3.5 w-3.5" strokeWidth={2.2} />
                        加购
                      </button>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="m-card mt-3 py-10 text-center text-[0.84rem] text-ink-mute">
          {loaded ? '该分类暂无作品，看看其他分类吧' : '正在加载作品…'}
        </div>
      )}

      {/* 5. 定制约稿推广横幅 */}
      {commissionProduct ? (
        <Link to={`/product/${commissionProduct.id}`} className="m-promo">
          <div className="min-w-0">
            <div className="m-promo-pill">
              <i />
              排期开放 · 一对一沟通
            </div>
            <h3>定制约稿 ¥{commissionProduct.price} / 千字</h3>
            <p>定金 50% 开工 · 按章交稿 · 尾款解锁全文</p>
          </div>
          <span className="m-promo-btn">去约稿</span>
        </Link>
      ) : null}

      {/* 6. 手机网页页脚 */}
      <footer className="m-footer">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-[0.84rem] font-extrabold text-ink">
            <span className="brand-mark !h-[22px] !w-[22px] !rounded-[6px]" aria-hidden />
            {brand} Lingxia
          </span>
          <span className="text-[0.72rem] text-ink-mute">© 2026 {brand}</span>
        </div>
        <div className="m-footer-links">
          <Link to="/shelf">我的书架</Link>
          <Link to="/orders">我的订单</Link>
          <Link to="/commissions">我的约稿</Link>
          {commissionProduct ? <Link to={`/product/${commissionProduct.id}`}>定制约稿</Link> : null}
        </div>
      </footer>
    </div>
  )
}
