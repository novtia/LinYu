import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { AuthorChatProvider } from './context/AuthorChatContext'
import { ChatSocketProvider } from './context/ChatSocketContext'
import { CartProvider } from './context/CartContext'
import { PurchaseResultProvider } from './context/PurchaseResultContext'
import { ToastProvider } from './context/ToastContext'
import { ShopLayout } from './components/ShopLayout'
import { TrafficTracker } from './components/TrafficTracker'
import { ShopPage } from './pages/ShopPage'

const ProductDetailPage = lazy(() => import('./pages/ProductDetailPage').then((m) => ({ default: m.ProductDetailPage })))
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })))
const OrdersListPage = lazy(() => import('./pages/OrdersListPage').then((m) => ({ default: m.OrdersListPage })))
const OrderDetailPage = lazy(() => import('./pages/OrderDetailPage').then((m) => ({ default: m.OrderDetailPage })))
const UsdtPayPage = lazy(() => import('./pages/UsdtPayPage').then((m) => ({ default: m.UsdtPayPage })))
const MyCommissionsPage = lazy(() => import('./pages/MyCommissionsPage').then((m) => ({ default: m.MyCommissionsPage })))
const ShelfPage = lazy(() => import('./pages/ShelfPage').then((m) => ({ default: m.ShelfPage })))
const ReaderPage = lazy(() => import('./pages/ReaderPage').then((m) => ({ default: m.ReaderPage })))

const AdminLayout = lazy(() => import('./pages/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })))
const DashboardPage = lazy(() => import('./pages/admin/DashboardPage').then((m) => ({ default: m.DashboardPage })))
const TrafficPage = lazy(() => import('./pages/admin/TrafficPage').then((m) => ({ default: m.TrafficPage })))
const ProductsPage = lazy(() => import('./pages/admin/ProductsPage').then((m) => ({ default: m.ProductsPage })))
const ProductFormPage = lazy(() => import('./pages/admin/ProductFormPage').then((m) => ({ default: m.ProductFormPage })))
const UsersPage = lazy(() => import('./pages/admin/UsersPage').then((m) => ({ default: m.UsersPage })))
const RevenuePage = lazy(() => import('./pages/admin/RevenuePage').then((m) => ({ default: m.RevenuePage })))
const PaymentChannelFormPage = lazy(() =>
  import('./pages/admin/PaymentChannelFormPage').then((m) => ({ default: m.PaymentChannelFormPage })),
)
const SettingsDesk = lazy(() => import('./pages/admin/SettingsDesk').then((m) => ({ default: m.SettingsDesk })))
const ConversationsPage = lazy(() => import('./pages/admin/ConversationsPage').then((m) => ({ default: m.ConversationsPage })))

function PageFallback() {
  return <div className="grid min-h-[40vh] place-items-center text-[0.86rem] text-ink-mute">加载中…</div>
}

function ToRevenue() {
  const { id } = useParams()
  const { search, hash } = useLocation()
  return <Navigate to={`/admin/revenue${id ? `/${encodeURIComponent(id)}` : ''}${search}${hash}`} replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ChatSocketProvider>
          <CartProvider>
            <ToastProvider>
              <AuthorChatProvider>
                <PurchaseResultProvider>
                  <TrafficTracker />
                  <Suspense fallback={<PageFallback />}>
                    <Routes>
                      <Route element={<ShopLayout />}>
                        <Route path="/" element={<ShopPage />} />
                        <Route path="/product/:id" element={<ProductDetailPage />} />
                        <Route path="/checkout" element={<CheckoutPage />} />
                        <Route path="/pay/usdt/:paymentId" element={<UsdtPayPage />} />
                        <Route path="/orders" element={<OrdersListPage />} />
                        <Route path="/orders/:id" element={<OrderDetailPage />} />
                        <Route path="/commissions" element={<MyCommissionsPage />} />
                        <Route path="/shelf" element={<ShelfPage />} />
                      </Route>
                      <Route path="/read/:id" element={<ReaderPage />} />
                      <Route path="/admin" element={<AdminLayout />}>
                        <Route index element={<DashboardPage />} />
                        <Route path="traffic" element={<TrafficPage />} />
                        <Route path="products" element={<ProductsPage />} />
                        <Route path="products/new" element={<ProductFormPage />} />
                        <Route path="products/:id/edit" element={<ProductFormPage />} />
                        <Route path="categories" element={<Navigate to="/admin/products?focus=categories" replace />} />
                        <Route path="users" element={<UsersPage />} />
                        <Route path="orders" element={<ToRevenue />} />
                        <Route path="orders/:id" element={<ToRevenue />} />
                        <Route path="revenue/:id?" element={<RevenuePage />} />
                        <Route path="conversations" element={<ConversationsPage />} />
                        <Route path="deliveries" element={<Navigate to="/admin/revenue#orders" replace />} />
                        <Route path="deliveries/:id" element={<Navigate to="/admin/revenue#orders" replace />} />
                        <Route path="payment" element={<div className="lx-desk -m-4 min-h-full bg-fog px-5 py-6 md:-m-6 md:px-7 md:py-7"><SettingsDesk focus="payment" /></div>} />
                        <Route path="payment/new" element={<PaymentChannelFormPage />} />
                        <Route path="payment/:id" element={<PaymentChannelFormPage />} />
                        <Route path="system" element={<div className="lx-desk -m-4 min-h-full bg-fog px-5 py-6 md:-m-6 md:px-7 md:py-7"><SettingsDesk focus="system" /></div>} />
                        <Route path="website" element={<div className="lx-desk -m-4 min-h-full bg-fog px-5 py-6 md:-m-6 md:px-7 md:py-7"><SettingsDesk focus="website" /></div>} />
                      </Route>
                    </Routes>
                  </Suspense>
                </PurchaseResultProvider>
              </AuthorChatProvider>
            </ToastProvider>
          </CartProvider>
        </ChatSocketProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}
