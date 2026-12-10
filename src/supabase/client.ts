import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured: boolean = Boolean(url && key)

/** Null when env vars are absent, so the game runs offline without crashing. */
export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

const PLAYER_ID_KEY = 'qwerty-of-the-dead:player-id'
let memoryPlayerId: string | null = null

function randomId(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return 'p_' + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('')
}

/** Anonymous per-tab identity. Persists in sessionStorage; falls back to memory if storage is blocked. */
export function getOrCreatePlayerId(): string {
  if (memoryPlayerId) return memoryPlayerId
  try {
    const existing = sessionStorage.getItem(PLAYER_ID_KEY)
    if (existing) return (memoryPlayerId = existing)
    const fresh = randomId()
    sessionStorage.setItem(PLAYER_ID_KEY, fresh)
    return (memoryPlayerId = fresh)
  } catch {
    return (memoryPlayerId = randomId())
  }
}
