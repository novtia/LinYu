import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type AuthorChatTarget = {
  productId?: number
  orderId?: string
  threadId?: string
}

type AuthorChatContextValue = {
  open: boolean
  target: AuthorChatTarget | null
  openAuthorChat: (target?: AuthorChatTarget) => void
  closeAuthorChat: () => void
  toggleAuthorChat: () => void
}

const AuthorChatContext = createContext<AuthorChatContextValue | null>(null)

export function AuthorChatProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<AuthorChatTarget | null>(null)

  const openAuthorChat = useCallback((nextTarget?: AuthorChatTarget) => {
    if (nextTarget && (nextTarget.productId != null || nextTarget.orderId || nextTarget.threadId)) {
      setTarget({ ...nextTarget })
    }
    setOpen(true)
  }, [])

  const closeAuthorChat = useCallback(() => {
    setOpen(false)
  }, [])

  const toggleAuthorChat = useCallback(() => {
    setOpen((prev) => !prev)
  }, [])

  const value = useMemo(
    () => ({ open, target, openAuthorChat, closeAuthorChat, toggleAuthorChat }),
    [open, target, openAuthorChat, closeAuthorChat, toggleAuthorChat],
  )

  return <AuthorChatContext.Provider value={value}>{children}</AuthorChatContext.Provider>
}

export function useAuthorChat() {
  const ctx = useContext(AuthorChatContext)
  if (!ctx) throw new Error('useAuthorChat must be used within AuthorChatProvider')
  return ctx
}
