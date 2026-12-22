import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ExternalLink, Globe2, LayoutDashboard, MonitorSmartphone, RefreshCw, Wallet } from 'lucide-react'
import { ApiError, api } from '../../lib/api'
import { deltaPct, periodRange, relStamp, type DeltaDir, type PeriodId } from '../../lib/desk'
import { yuanText } from '../../lib/ledger'
import { useToast } from '../../context/ToastContext'
import type { TrafficBucketItem, TrafficOverview } from '../../types'
import { AreaChart, Spark } from './deskCharts'
import '../../styles/admin.css'

const PERIODS: PeriodId[] = ['today', '7', '30', 'month']

const SOURCE_COLORS: Record<string, string> = {
  direct: 'var(--teal)',
  search: 'var(--gold)',
  social: '#2b7a78',
  external: '#14201c',
}

const DEVICE_COLORS: Record<string, string> = {
  mobile: 'var(--teal)',
  desktop: '#14201c',
  tablet: 'var(--gold)',
}

type HitFilter = 'all' | 'product' | 'checkout' | 'content' | 'external'

function bounceDelta(cur: number, prev: number): { dir: DeltaDir; text: string } {
  if (!prev) return { dir: 'flat', text: cur ? '上期为 0' : '与上期持平' }
  const diff = Math.round((cur - prev) * 10) / 10
  if (diff < 0) return { dir: 'up', text: `${diff}pt 粘性提升` }
  if (diff > 0) return { dir: 'down', text: `+${diff}pt 跳出升高` }
  return { dir: 'flat', text: '与上期持平' }
}

function fmtClock(isoTime: string) {
  const d = new Date(isoTime)
  if (!Number.isFinite(d.getTime())) return '—'
  const sh = new Date(d.getTime() + 8 * 3600 * 1000)
  const mm = String(sh.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(sh.getUTCDate()).padStart(2, '0')
  const hh = String(sh.getUTCHours()).padStart(2, '0')
  const mi = String(sh.getUTCMinutes()).padStart(2, '0')
  const ss = String(sh.getUTCSeconds()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}:${ss}`
}

export function TrafficPage() {
  const { showToast } = useToast()
  const [period, setPeriod] = useState<PeriodId>('30')
  const [data, setData] = useState<TrafficOverview | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [hitFilter, setHitFilter] = useState<HitFilter>('all')

  const loadData = useCallback(
    async (p: PeriodId, silent = false) => {
      if (!silent) setRefreshing(true)
      try {
        const res = await api.get<TrafficOverview>(`/api/traffic/overview?period=${p}`)
        setData(res)
      } catch (e) {
        showToast(e instanceof ApiError ? e.message : '流量统计加载失败')
      } finally {
        setRefreshing(false)
      }
    },
    [showToast],
  )

  useEffect(() => {
    loadData(period)
  }, [period, loadData])

  const filteredHits = useMemo(() => {
    const list = data?.recent_hits || []
    if (hitFilter === 'all') return list
    if (hitFilter === 'product') return list.filter((h) => h.kind === 'product')
    if (hitFilter === 'checkout') return list.filter((h) => h.kind === 'checkout' || h.kind === 'orders')
    if (hitFilter === 'content') return list.filter((h) => h.kind === 'shelf' || h.kind === 'reader' || h.kind === 'commissions')
    if (hitFilter === 'external') return list.filter((h) => h.ref_source !== 'direct')
    return list
  }, [data, hitFilter])

  if (!data) return <div className="px-1 py-2 text-ink-mute">加载中…</div>

  const { kpis, series, funnel, top_products, top_pages, sources, top_referrers, devices, browsers, os_list, countries } = data
  // AreaChart 内部采用累加堆叠渲染，顶层传入 (PV - UV) 使总曲线精确等于 PV，底层曲线精确等于 UV
  const repeatPvSeries = series.pv.map((v, i) => Math.max(0, v - (series.uv[i] || 0)))
  const peakPvIdx = series.pv.reduce((best, v, i) => (v > (series.pv[best] || 0) ? i : best), 0)
  const peakUvIdx = series.uv.reduce((best, v, i) => (v > (series.uv[best] || 0) ? i : best), 0)
  const activeBuckets = series.unit === 'hour' ? Math.max(1, new Date().getHours() + 1) : Math.max(1, series.labels.length)
  const avgBucketUv = Math.round((kpis.uv / activeBuckets) * 10) / 10

  const hourMax = Math.max(1, ...series.hours_24)
  const hotHour = series.hours_24.reduce((best, v, i) => (v > series.hours_24[best] ? i : best), 0)

  const uvD = deltaPct(kpis.uv, kpis.prev_uv)
  const pvD = deltaPct(kpis.pv, kpis.prev_pv)
  const convD = deltaPct(kpis.conversion_rate, kpis.prev_conversion_rate)
  const bncD = bounceDelta(kpis.bounce_rate, kpis.prev_bounce_rate)

  const pulseItems = [
    {
      label: '独立访客 UV',
      unit: `${kpis.sessions.toLocaleString()} 次会话`,
      val: kpis.uv.toLocaleString(),
      d: uvD,
      spark: series.uv,
    },
    {
      label: '页面浏览 PV',
      unit: `单次 ${kpis.avg_pages} 页`,
      val: kpis.pv.toLocaleString(),
      d: pvD,
      spark: series.pv,
    },
    {
      label: '访客转化率',
      unit: `成单 ${kpis.paid_orders} 笔`,
      val: `${kpis.conversion_rate}%`,
      d: convD,
      spark: undefined,
    },
    {
      label: '单页跳出率',
      unit: '仅看 1 页离开',
      val: `${kpis.bounce_rate}%`,
      d: bncD,
      spark: undefined,
    },
  ]

  const prodVisitedStep = funnel.find((f) => f.key === 'product')
  const checkoutStep = funnel.find((f) => f.key === 'checkout')

  return (
    <div className="lx-desk -m-4 min-h-full bg-fog px-5 py-6 md:-m-6 md:px-7 md:py-7">
      <div className="desk-inner">
        <section className="dispatch-hero">
          <div>
            <div className="hero-top-meta">
              <span className="hero-badge">TRAFFIC TELEMETRY</span>
              <span className="traffic-online-pill">
                <i className={kpis.online_now > 0 ? 'live' : ''} />
                当前在线 {kpis.online_now} 人
              </span>
              <span>已过滤后台、管理员与爬虫</span>
            </div>
            <h1>客流与转化观测台</h1>
            <p className="lead">
              {data.period_label}累计浏览 <b>{kpis.pv.toLocaleString()}</b> 次，独立访客{' '}
              <b>{kpis.uv.toLocaleString()}</b> 人（共 <b>{kpis.sessions.toLocaleString()}</b> 次会话，单次浏览{' '}
              <b>{kpis.avg_pages}</b> 页）。同期达成付款 <b>{kpis.paid_orders}</b> 笔，整站访客成单转化率{' '}
              <b>{kpis.conversion_rate}%</b>。
            </p>
            <div className="hero-bar">
              <div className="dark-periods">
                {PERIODS.map((id) => (
                  <button key={id} type="button" className={period === id ? 'on' : ''} onClick={() => setPeriod(id)}>
                    {periodRange(id).label}
                  </button>
                ))}
              </div>
              <div className="quick-links">
                <button
                  type="button"
                  className="hero-action-btn"
                  disabled={refreshing}
                  onClick={() => loadData(period)}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  刷新
                </button>
                <Link to="/admin">
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  回概览
                </Link>
                <Link to="/admin/revenue">
                  <Wallet className="h-3.5 w-3.5" />
                  看营收
                </Link>
              </div>
            </div>
          </div>

          <div className="pulse-grid" aria-label="核心客流脉搏">
            {pulseItems.map((it) => (
              <article className="pulse-card" key={it.label}>
                <div className="plbl">
                  <span>{it.label}</span>
                  <span>{it.unit}</span>
                </div>
                <div className="pval">{it.val}</div>
                <div className="psub">
                  <span className={`pdelta ${it.d.dir}`}>{it.d.text}</span>
                  {it.spark ? (
                    <span style={{ color: it.d.dir === 'down' ? '#fca5a5' : 'var(--mint)' }}>
                      <Spark values={it.spark} down={it.d.dir === 'down'} />
                    </span>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        </section>

        <div className="bento-top">
          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                浏览与访客走势
                <small>{series.unit === 'hour' ? '今日按小时 · 上海时区' : `${data.period_label} · 按日分布`}</small>
              </h2>
              <span className="mono text-[0.74rem] text-ink-mute">
                近 5 分钟在线 <b className="text-teal">{kpis.online_now}</b> 人
              </span>
            </div>
            <div className="legend" style={{ marginTop: 10 }}>
              <span>
                <i style={{ background: 'rgba(15,110,92,.88)' }} />
                独立访客 UV
              </span>
              <span>
                <i style={{ background: 'rgba(127,212,184,.72)' }} />
                总浏览量 PV
              </span>
            </div>
            <AreaChart
              labels={series.labels}
              series={[
                { values: series.uv, fill: 'rgba(15,110,92,.86)', stroke: '#0f6e5c' },
                { values: repeatPvSeries, fill: 'rgba(127,212,184,.52)', stroke: '#3aa388' },
              ]}
              tip={(i) => (
                <>
                  <b>{series.labels[i]}</b>
                  <div>浏览 PV {(series.pv[i] || 0).toLocaleString()}</div>
                  <div>访客 UV {(series.uv[i] || 0).toLocaleString()}</div>
                </>
              )}
            />
            <div className="chart-foot">
              <span>
                峰值 PV <b>{(series.pv[peakPvIdx] || 0).toLocaleString()}</b> · {series.labels[peakPvIdx] || '—'}
              </span>
              <span>
                峰值 UV <b>{(series.uv[peakUvIdx] || 0).toLocaleString()}</b> · {series.labels[peakUvIdx] || '—'}
              </span>
              <span>
                {series.unit === 'hour' ? '时均 UV' : '日均 UV'} <b>{avgBucketUv}</b>
              </span>
              <span>
                人均浏览 <b>{kpis.uv ? (kpis.pv / kpis.uv).toFixed(1) : '0.0'} 页/人</b>
              </span>
            </div>

            <div className="ribbon-box" style={{ marginTop: 16 }}>
              <div className="ribbon-head">
                <span>24 小时浏览活跃节律</span>
                <small>
                  {series.hours_24[hotHour]
                    ? `最活跃时段 ${String(hotHour).padStart(2, '0')}:00（${series.hours_24[hotHour]} PV）`
                    : '暂无时段浏览数据'}
                </small>
              </div>
              <div className="ribbon-grid" aria-label="24小时浏览分布">
                {series.hours_24.map((val, h) => {
                  const pct = val ? Math.max(12, Math.round((val / hourMax) * 100)) : 7
                  const op = !val ? 1 : Number((0.32 + 0.68 * (val / hourMax)).toFixed(2))
                  return (
                    <div
                      key={h}
                      className={`ribbon-cell${h === hotHour && val ? ' hot' : ''}`}
                      title={`${String(h).padStart(2, '0')}:00 · ${val} PV`}
                    >
                      <div
                        className="bar"
                        style={{
                          height: `${pct}%`,
                          background: val ? 'var(--teal)' : 'rgba(20,32,28,.08)',
                          opacity: op,
                        }}
                      />
                    </div>
                  )
                })}
              </div>
              <div className="ribbon-axis">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>
          </section>

          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                浏览 → 付款漏斗
                <small>{data.period_label}</small>
              </h2>
              <Link to="/admin/revenue#orders">去订单台账</Link>
            </div>
            <ol className="traffic-funnel-list">
              {funnel.map((step, idx) => (
                <li key={step.key}>
                  <div className="tf-top">
                    <span className="tf-name">
                      <b>
                        {idx + 1}. {step.label}
                      </b>
                      <small>{step.hint}</small>
                    </span>
                    <span className="tf-nums">
                      <b>{step.count.toLocaleString()}</b>
                      <small>{idx === 0 ? '基准 100%' : `占总 UV ${step.rate_from_top}%`}</small>
                    </span>
                  </div>
                  <div className="tf-bar-row">
                    <div className="tf-track">
                      <i
                        style={{
                          width: `${Math.max(step.count > 0 ? 3 : 0, Math.min(100, step.rate_from_top))}%`,
                          background: idx >= 3 ? 'var(--gold)' : 'var(--teal)',
                        }}
                      />
                    </div>
                    <span className="tf-step-rate" title="较上一步留存转化率">
                      {idx === 0 ? '100%' : `环比 ${step.rate_from_prev}%`}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
            <p className="funnel-note" style={{ marginTop: 14 }}>
              {kpis.uv > 0 ? (
                <>
                  进站访客中有 <b>{prodVisitedStep?.rate_from_top ?? 0}%</b> 点开了商品详情，{' '}
                  <b>{checkoutStep?.rate_from_top ?? 0}%</b> 抵达收银台，最终成单转化率 <b>{kpis.conversion_rate}%</b>。
                </>
              ) : (
                '等待前台访客浏览后自动生成转化漏斗诊断。'
              )}
            </p>
          </section>
        </div>

        <div className="traffic-two-col">
          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                商品热度与浏览转化
                <small>{data.period_label} · 按访客 UV 排序</small>
              </h2>
              <Link to="/admin/products">商品管理</Link>
            </div>
            {top_products.length ? (
              <ol className="rank-list">
                {top_products.map((p, i) => (
                  <li key={p.product_id}>
                    <span className="rk">{i + 1}</span>
                    <div className="nm">
                      <div className="flex items-center gap-1.5">
                        <Link
                          to={`/admin/products/${p.product_id}/edit`}
                          className="truncate font-bold text-ink hover:text-teal"
                        >
                          {p.name}
                        </Link>
                        <span className={`tag ${p.sale_mode === 'commission' ? 'gold' : ''}`}>
                          {p.sale_mode === 'commission' ? '约稿' : '成品'}
                        </span>
                      </div>
                      <span>
                        {p.uv.toLocaleString()} 访客 · {p.pv.toLocaleString()} 浏览 · 成单 {p.paid_orders} 笔（
                        {yuanText(p.revenue)}）
                      </span>
                      <div className={`share ${p.sale_mode === 'commission' ? 'gold' : ''}`}>
                        <i style={{ width: `${Math.min(100, Math.round(p.conversion_rate))}%` }} />
                      </div>
                    </div>
                    <span className="amt">
                      {p.conversion_rate}%
                      <small>UV转化率</small>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="py-8 text-[0.84rem] text-ink-mute">该周期内暂无商品详情页浏览记录</p>
            )}
          </section>

          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                受访页面排行
                <small>全站前台与阅读路由</small>
              </h2>
              <Link to="/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1">
                打开商城
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            {top_pages.length ? (
              <ol className="rank-list">
                {top_pages.map((pg, i) => (
                  <li key={pg.path}>
                    <span className="rk">{i + 1}</span>
                    <div className="nm">
                      <b>{pg.title}</b>
                      <span className="mono">
                        {pg.path} · {pg.uv.toLocaleString()} UV
                      </span>
                      <div className="share">
                        <i style={{ width: `${Math.min(100, Math.round(pg.share_pct))}%` }} />
                      </div>
                    </div>
                    <span className="amt">
                      {pg.pv.toLocaleString()} PV
                      <small>{pg.share_pct}%</small>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="py-8 text-[0.84rem] text-ink-mute">该周期内暂无受访页面记录</p>
            )}
          </section>
        </div>

        <div className="bento-mid">
          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                <Activity className="h-4 w-4 text-teal" />
                流量来源与引流
              </h2>
            </div>
            <BucketMix items={sources} colorMap={SOURCE_COLORS} emptyText="暂无来源数据" />

            <div className="stack-sub" style={{ marginTop: 18 }}>
              <div className="stack-title">
                <span>Top 外部引流域名</span>
                <span style={{ color: 'var(--ink-mute)' }}>PV / UV</span>
              </div>
              {top_referrers.length ? (
                <ul className="mix-key" style={{ marginTop: 8 }}>
                  {top_referrers.map((r) => (
                    <li key={r.key}>
                      <span className="mono truncate">{r.label}</span>
                      <b>
                        {r.pv} PV · {r.uv} UV
                      </b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2.5 text-[0.76rem] text-ink-mute">本期均为直接访问或站内书签进入，暂无第三方外链引流。</p>
              )}
            </div>
          </section>

          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                <MonitorSmartphone className="h-4 w-4 text-teal" />
                终端与客户端环境
              </h2>
            </div>
            <BucketMix items={devices} colorMap={DEVICE_COLORS} emptyText="暂无设备数据" />

            <div className="stack-sub" style={{ marginTop: 18 }}>
              <div className="stack-title">
                <span>浏览器与内置容器</span>
                <span style={{ color: 'var(--ink-mute)' }}>占比</span>
              </div>
              {browsers.length ? (
                <ul className="mix-key" style={{ marginTop: 8 }}>
                  {browsers.map((b) => (
                    <li key={b.key}>
                      <span>{b.label}</span>
                      <b>
                        {b.pv} PV · {b.pct}%
                      </b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2.5 text-[0.76rem] text-ink-mute">暂无浏览器分布数据</p>
              )}

              {os_list.length ? (
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--line)] pt-3">
                  {os_list.map((o) => (
                    <span key={o.key} className="tag mute">
                      {o.label} · {o.pct}%
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <section className="lx-card">
            <div className="lx-card-head">
              <h2>
                <Globe2 className="h-4 w-4 text-teal" />
                访客地域分布
                <small>Cloudflare 边缘识别</small>
              </h2>
            </div>
            {countries.length ? (
              <ul className="geo-list">
                {countries.map((c) => (
                  <li key={c.key}>
                    <div className="geo-top">
                      <b>{c.label}</b>
                      <span className="mono">
                        {c.uv.toLocaleString()} UV · {c.pv.toLocaleString()} PV（{c.pct}%）
                      </span>
                    </div>
                    <div className="share">
                      <i style={{ width: `${Math.max(2, Math.min(100, Math.round(c.pct)))}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-8 text-[0.82rem] text-ink-mute">暂无地域数据</p>
            )}
          </section>
        </div>

        <section className="lx-card mt-5">
          <div className="lx-card-head flex-wrap">
            <h2>
              最近访客实时流
              <small>展示最新 {filteredHits.length} 条访问轨迹 · IP 自动脱敏</small>
            </h2>
            <div className="chips">
              {(
                [
                  ['all', '全部'],
                  ['product', '商品详情'],
                  ['checkout', '结算/订单'],
                  ['content', '书架/阅读/约稿'],
                  ['external', '外部引流'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={hitFilter === k ? 'on' : ''}
                  onClick={() => setHitFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredHits.length ? (
            <div className="overflow-x-auto">
              <table className="sheet">
                <thead>
                  <tr>
                    <th>访问时间</th>
                    <th>受访页面</th>
                    <th>访客标识</th>
                    <th>来源</th>
                    <th>终端环境</th>
                    <th>地区 / 网段</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHits.map((h) => (
                    <tr key={h.id} style={{ cursor: 'default' }}>
                      <td className="whitespace-nowrap">
                        <span className="font-semibold">{relStamp(h.at)}</span>
                        <span className="sub mono">{fmtClock(h.at)}</span>
                      </td>
                      <td>
                        <span className="name">{h.title}</span>
                        <span className="sub mono">{h.path}</span>
                      </td>
                      <td className="whitespace-nowrap">
                        {h.username ? (
                          <span className="tag">{h.username}</span>
                        ) : (
                          <span className="mono text-[0.78rem] text-ink-mute">游客 {h.visitor_tag}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap">
                        <span className={`tag ${h.ref_source === 'direct' ? 'mute' : 'gold'}`}>{h.ref_label}</span>
                        {h.referrer_host ? <span className="sub mono">{h.referrer_host}</span> : null}
                      </td>
                      <td className="whitespace-nowrap">
                        <span>
                          {h.device_label} · {h.browser}
                        </span>
                        <span className="sub">{h.os}</span>
                      </td>
                      <td className="whitespace-nowrap">
                        <span>{h.country}</span>
                        <span className="sub mono">{h.ip_masked}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="py-8 text-[0.84rem] text-ink-mute">暂无符合筛选条件的访客浏览记录</p>
          )}
        </section>
      </div>
    </div>
  )
}

function BucketMix({
  items,
  colorMap,
  emptyText,
}: {
  items: TrafficBucketItem[]
  colorMap: Record<string, string>
  emptyText: string
}) {
  if (!items.length) {
    return <p className="py-6 text-[0.82rem] text-ink-mute">{emptyText}</p>
  }
  const palette = ['var(--teal)', 'var(--gold)', '#14201c', 'var(--mint)', '#5a7d73']
  return (
    <div className="mix">
      <div className="mix-bar">
        {items.map((it, idx) => (
          <i
            key={it.key}
            style={{
              width: `${Math.max(1, it.pct)}%`,
              background: colorMap[it.key] || palette[idx % palette.length],
            }}
            title={`${it.label} ${it.pct}%`}
          />
        ))}
      </div>
      <ul className="mix-key">
        {items.map((it, idx) => (
          <li key={it.key}>
            <span>
              <i className="dot" style={{ background: colorMap[it.key] || palette[idx % palette.length] }} />
              {it.label}
            </span>
            <b>
              {it.uv.toLocaleString()} UV · {it.pct}%
            </b>
          </li>
        ))}
      </ul>
    </div>
  )
}
