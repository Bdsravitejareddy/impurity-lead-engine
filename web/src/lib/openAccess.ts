// "Continue as guest" on the login screen starts a Supabase anonymous session,
// which the database treats like the read-only guest account (see the
// visitor_read_only migration). Guests and the shared Guest account run in
// guest mode: every screen works, nothing is saved (lib/guestMode).
import { isGuestEmail } from './guest'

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
