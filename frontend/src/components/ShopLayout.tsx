import { lazy, Suspense } from 'react'
import { Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { Topbar } from './Topbar'
import { AuthorChatWidget } from './AuthorChatWidget'

const AuthModal = lazy(() => import('./AuthModal').then((m) => ({ default: m.AuthModal })))

function LazyAuthModal() {
  const { authOpen } = useAuth()
  if (!authOpen) return null
  return (
    <Suspense fallback={null}>
      <AuthModal />
    </Suspense>
  )
}

export function ShopLayout() {
  return (
    <>
      <Topbar />
      <Outlet />
      <LazyAuthModal />
      <AuthorChatWidget />
    </>
  )
}
