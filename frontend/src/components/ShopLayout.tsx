import { Outlet } from 'react-router-dom'
import { Topbar } from './Topbar'
import { AuthModal } from './AuthModal'
import { AuthorChatWidget } from './AuthorChatWidget'

export function ShopLayout() {
  return (
    <>
      <Topbar />
      <Outlet />
      <AuthModal />
      <AuthorChatWidget />
    </>
  )
}
