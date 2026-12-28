import { createClient } from '@supabase/supabase-js'
import { guardWrites } from '../lib/guestMode'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const hasSupabaseConfig = Boolean(url && key)
export const supabaseUrl = url || ''
export const supabaseKey = key || ''
// Wrapped so guest mode can skip writes (see lib/guestMode).
export const supabase = hasSupabaseConfig ? guardWrites(createClient(url!, key!, {
  auth: {
    flowType: 'implicit',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})) : null
