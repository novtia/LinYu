import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Menu, ShoppingBag, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useCart } from '../context/CartContext'
import { useChatSocket } from '../context/ChatSocketContext'
import { useToast } from '../context/ToastContext'
import { CartDropdown } from './CartDropdown'

function subscribeBodyNav(cb: () => void) {
  const obs = new MutationObserver(cb)
  obs.observe(document.body, { attributes: true, attributeFilter: ['data-nav'] })
  return () => obs.disconnect()
}

function bodyNav() {
  return document.body.getAttribute('data-nav') || ''
}

export function Topbar() {
  const { user, openAuth, logout, publicSettings } = useAuth()
  const { unreadUser } = useChatSocket()
  const { count, open: cartOpen, closeCart, toggleCart } = useCart()
  const { showToast } = useToast()
  const [menuOpen, setMenuOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const cartRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const brand = publicSettings?.name || '领匣'
  const pageNav = useSyncExternalStore(subscribeBodyNav, bodyNav, () => '')
  const commissionsOn = pathname.startsWith('/commissions') || pageNav === 'commissions'
  const commissionOn = (pathname === '/' && hash === '#commission') || pageNav === 'commission'
  const ordersOn = pathname.startsWith('/orders')
  const shelfOn = pathname.startsWith('/shelf')
  const shopOn = !commissionsOn && !commissionOn && !ordersOn && (pathname.startsWith('/product') || pathname === '/')

  useEffect(() => {
    if (!menuOpen && !cartOpen && !drawerOpen) return
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node
      if (menuOpen && menuRef.current && !menuRef.current.contains(target)) setMenuOpen(false)
      if (cartOpen && cartRef.current && !cartRef.current.contains(target)) closeCart()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false)
        setDrawerOpen(false)
        closeCart()
      }
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen, cartOpen, drawerOpen, closeCart])

  useEffect(() => {
    if (!drawerOpen) return
    let prev: string | null = null
    const raf = requestAnimationFrame(() => {
      prev = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    })
    return () => {
      cancelAnimationFrame(raf)
      if (prev !== null) document.body.style.overflow = prev
    }
  }, [drawerOpen])

  return (
    <header className="shop-top">
      <div className="shop-top-inner">
        <Link
          to="/"
          className="shop-brand"
          onClick={() => {
            if (pathname === '/') window.scrollTo({ top: 0, behavior: 'smooth' })
          }}
        >
          <span className="brand-mark" aria-hidden />
          {brand}
          <small>LINGXIA</small>
        </Link>
        <nav className="shop-nav">
          <Link to="/" className={shopOn ? 'active' : undefined}>
            商城
          </Link>
          <Link to={{ pathname: '/', hash: 'commission' }} className={commissionOn ? 'active' : undefined}>
            约稿
          </Link>
          <Link to="/shelf" className={shelfOn ? 'active' : undefined}>
            我的书架
          </Link>
          <Link to="/orders" className={ordersOn ? 'active' : undefined}>
            我的订单
          </Link>
          <Link to="/commissions" className={commissionsOn ? 'active' : undefined}>
            我的约稿
            {unreadUser > 0 ? <span className="nav-unread">{unreadUser > 99 ? '99+' : unreadUser}</span> : null}
          </Link>
        </nav>
        <div className="shop-right">
          <div className="relative" ref={cartRef}>
            <button
              type="button"
              aria-label="购物车"
              aria-expanded={cartOpen}
              aria-haspopup="dialog"
              className={`cart-btn ${cartOpen ? 'open' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                setMenuOpen(false)
                toggleCart()
              }}
            >
              <ShoppingBag className="h-[15px] w-[15px]" strokeWidth={1.8} />
              {count > 0 ? <span className="dot-n">{count > 99 ? '99+' : count}</span> : null}
            </button>
            {cartOpen ? <CartDropdown /> : null}
          </div>

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              aria-label="用户菜单"
              aria-expanded={menuOpen}
              onClick={(e) => {
                e.stopPropagation()
                closeCart()
                if (user) setMenuOpen((v) => !v)
                else openAuth('login')
              }}
              className={`grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full text-[0.8rem] font-bold transition hover:-translate-y-px ${
                user ? 'bg-ink text-white' : 'bg-paper-2 text-ink-soft'
              }`}
            >
              {user ? (
                user.username.slice(0, 1).toUpperCase()
              ) : (
                <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current stroke-[1.8]">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21c1.5-4 5-6 8-6s6.5 2 8 6" />
                </svg>
              )}
            </button>
            {menuOpen && user && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-[calc(100%+10px)] right-0 z-45 w-[min(220px,calc(100vw-24px))] rounded-[14px] border border-[var(--line)] bg-white p-2 shadow-[0_18px_40px_-28px_rgba(20,32,28,.35)] md:left-1/2 md:right-auto md:-translate-x-1/2"
              >
                <div className="mb-1.5 border-b border-[var(--line)] px-3 py-2.5">
                  <strong className="block text-[0.95rem]">{user.username}</strong>
                  <span className="text-[0.78rem] text-ink-mute">{user.role === 'admin' ? '管理员' : '普通用户'}</span>
                </div>
                <MenuBtn
                  onClick={() => {
                    setMenuOpen(false)
                    showToast(`${user.username} · ${user.role === 'admin' ? '管理员' : '普通用户'}`)
                  }}
                >
                  账号信息
                </MenuBtn>
                <MenuBtn
                  onClick={() => {
                    setMenuOpen(false)
                    navigate('/shelf')
                  }}
                >
                  我的书架
                </MenuBtn>
                <MenuBtn
                  onClick={() => {
                    setMenuOpen(false)
                    navigate('/orders')
                  }}
                >
                  我的订单
                </MenuBtn>
                <MenuBtn
                  onClick={() => {
                    setMenuOpen(false)
                    navigate('/commissions')
                  }}
                >
                  <span className="flex w-full items-center justify-between gap-3">
                    我的约稿
                    {unreadUser > 0 ? <span className="cm-unread">{unreadUser > 99 ? '99+' : unreadUser}</span> : null}
                  </span>
                </MenuBtn>
                {user.role === 'admin' && (
                  <MenuBtn
                    onClick={() => {
                      setMenuOpen(false)
                      navigate('/admin')
                    }}
                  >
                    进入控制台
                  </MenuBtn>
                )}
                <MenuBtn
                  danger
                  onClick={() => {
                    setMenuOpen(false)
                    logout()
                    showToast('已退出登录')
                    navigate('/')
                  }}
                >
                  退出登录
                </MenuBtn>
              </div>
            )}
          </div>

          <button
            type="button"
            className="shop-mob-menu-btn"
            aria-label="打开导航菜单"
            aria-expanded={drawerOpen}
            onClick={() => {
              closeCart()
              setMenuOpen(false)
              setDrawerOpen(true)
            }}
          >
            <Menu className="h-[18px] w-[18px]" strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* 手机端单行横向网页导航条 */}
      <nav className="shop-subnav" aria-label="移动端主导航">
        <Link to="/" className={shopOn ? 'active' : undefined}>
          商城
        </Link>
        <Link to={{ pathname: '/', hash: 'commission' }} className={commissionOn ? 'active' : undefined}>
          约稿
        </Link>
        <Link to="/shelf" className={shelfOn ? 'active' : undefined}>
          我的书架
        </Link>
        <Link to="/orders" className={ordersOn ? 'active' : undefined}>
          我的订单
        </Link>
        <Link to="/commissions" className={commissionsOn ? 'active' : undefined}>
          我的约稿
          {unreadUser > 0 ? <span className="nav-unread">{unreadUser > 99 ? '99+' : unreadUser}</span> : null}
        </Link>
      </nav>

      {/* 手机端网页侧边菜单抽屉（挂载到 body 避免被 header 层级劫持 fixed） */}
      {typeof document !== 'undefined'
        ? createPortal(
            <>
              <div
                className={`shop-drawer-mask ${drawerOpen ? 'open' : ''}`}
                onClick={() => setDrawerOpen(false)}
                aria-hidden
              />
              <aside className={`shop-drawer ${drawerOpen ? 'open' : ''}`} aria-label="站点菜单" aria-hidden={!drawerOpen}>
                <div className="shop-drawer-head">
                  <span className="shop-brand">
                    <span className="brand-mark" aria-hidden />
                    {brand}
                  </span>
                  <button type="button" className="shop-drawer-close" onClick={() => setDrawerOpen(false)} aria-label="关闭菜单">
                    <X className="h-[18px] w-[18px]" strokeWidth={2} />
                  </button>
                </div>
                <div className="shop-drawer-links">
                  <Link to="/" className={shopOn ? 'active' : undefined} onClick={() => setDrawerOpen(false)}>
                    商城首页
                  </Link>
                  <Link to={{ pathname: '/', hash: 'commission' }} className={commissionOn ? 'active' : undefined} onClick={() => setDrawerOpen(false)}>
                    定制约稿
                  </Link>
                  <Link to="/shelf" className={shelfOn ? 'active' : undefined} onClick={() => setDrawerOpen(false)}>
                    我的书架
                  </Link>
                  <Link to="/orders" className={ordersOn ? 'active' : undefined} onClick={() => setDrawerOpen(false)}>
                    我的订单
                  </Link>
                  <Link to="/commissions" className={commissionsOn ? 'active' : undefined} onClick={() => setDrawerOpen(false)}>
                    <span>我的约稿</span>
                    {unreadUser > 0 ? <span className="cm-unread">{unreadUser > 99 ? '99+' : unreadUser}</span> : null}
                  </Link>
                  {user?.role === 'admin' ? (
                    <Link to="/admin" onClick={() => setDrawerOpen(false)}>
                      进入控制台
                    </Link>
                  ) : null}
                </div>
                <div className="shop-drawer-foot">
                  {user ? (
                    <button
                      type="button"
                      className="shop-drawer-auth danger"
                      onClick={() => {
                        setDrawerOpen(false)
                        logout()
                        showToast('已退出登录')
                        navigate('/')
                      }}
                    >
                      退出登录（{user.username}）
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="shop-drawer-auth"
                      onClick={() => {
                        setDrawerOpen(false)
                        openAuth('login')
                      }}
                    >
                      登录 / 注册
                    </button>
                  )}
                </div>
              </aside>
            </>,
            document.body,
          )
        : null}
    </header>
  )
}

function MenuBtn({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-left text-[0.9rem] ${
        danger ? 'text-danger hover:bg-[rgba(180,35,24,.08)]' : 'text-ink-soft hover:bg-paper hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}
