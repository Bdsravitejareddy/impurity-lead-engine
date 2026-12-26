// The dashboard opens without a login screen. A visitor with no session gets a
// Supabase anonymous session, which the database treats like the read-only
// guest (see the visitor_read_only migration). Anyone who wants to sign in
// properly clicks "Sign in"; that choice is remembered for this browser tab.
import { isGuestEmail } from './guest'

const WANTS_LOGIN = 'svak:wants-login'

export function wantsLogin(store: Pick<Storage, 'getItem'> | undefined = globalThis.sessionStorage): boolean {
  try { return store?.getItem(WANTS_LOGIN) === '1' } catch { return false }
}

export function setWantsLogin(value: boolean, store: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.sessionStorage): void {
  try { if (value) store?.setItem(WANTS_LOGIN, '1'); else store?.removeItem(WANTS_LOGIN) } catch { /* storage blocked */ }
}

export const isVisitor = (session: any): boolean => Boolean(session?.user?.is_anonymous)
export const isReadOnly = (session: any): boolean => isVisitor(session) || isGuestEmail(session?.user?.email)

/** Start an anonymous session. False when anonymous sign-ins are off or fail, so the login screen shows instead. */
export async function enterAsVisitor(client: any): Promise<boolean> {
  if (typeof client?.auth?.signInAnonymously !== 'function') return false
  try {
    const { data, error } = await client.auth.signInAnonymously()
    return !error && Boolean(data?.session)
  } catch { return false }
}
