import { supabase } from './client'

export type ScoreMode = 'solo' | 'versus'

export interface ArcadeScore {
  id: string
  initials: string
  score: number
  wpm: number
  max_streak: number
  mode: ScoreMode
  created_at: string
}

export interface CustomPhrase {
  id: string
  phrase: string
  author_initials: string
  created_at: string
}

export const PHRASE_MIN_LENGTH = 4
export const PHRASE_MAX_LENGTH = 28

/** Uppercase, strip anything outside A-Z / 0-9, pad or cut to exactly 3 chars. */
export function sanitizeInitials(raw: string): string {
  return (raw.toUpperCase().replace(/[^A-Z0-9]/g, '') + 'AAA').slice(0, 3)
}

/** Uppercase A-Z and single spaces only: the engine can only type letters and spaces. */
export function sanitizePhrase(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z ]/g, '')
    .replace(/ +/g, ' ')
    .trim()
}

const clampInt = (n: number, max: number) =>
  Math.max(0, Math.min(max, Math.round(Number.isFinite(n) ? n : 0)))

export async function fetchLeaderboard(limit = 10): Promise<ArcadeScore[]> {
  if (!supabase) return []
  try {
    const { data, error } = await supabase
      .from('arcade_scores')
      .select('id, initials, score, wpm, max_streak, mode, created_at')
      .order('score', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(limit)
    if (error) throw error
    return (data ?? []) as ArcadeScore[]
  } catch (err) {
    console.warn('[supabase] fetchLeaderboard failed', err)
    return []
  }
}

export async function submitScore(entry: {
  initials: string
  score: number
  wpm: number
  maxStreak: number
  mode: ScoreMode
}): Promise<boolean> {
  if (!supabase) return false
  try {
    const { error } = await supabase.from('arcade_scores').insert({
      initials: sanitizeInitials(entry.initials),
      score: clampInt(entry.score, 10_000_000),
      wpm: clampInt(entry.wpm, 400),
      max_streak: clampInt(entry.maxStreak, 100_000),
      mode: entry.mode,
    })
    if (error) throw error
    return true
  } catch (err) {
    console.warn('[supabase] submitScore failed', err)
    return false
  }
}

/** Newest community phrases, ready for GameApi.addWords. */
export async function fetchCustomPhrases(limit = 50): Promise<string[]> {
  if (!supabase) return []
  try {
    const { data, error } = await supabase
      .from('custom_phrases')
      .select('phrase')
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return ((data ?? []) as Pick<CustomPhrase, 'phrase'>[]).map((row) => row.phrase)
  } catch (err) {
    console.warn('[supabase] fetchCustomPhrases failed', err)
    return []
  }
}

export async function submitCustomPhrase(
  phrase: string,
  authorInitials: string,
): Promise<{ ok: boolean; error?: string }> {
  const clean = sanitizePhrase(phrase)
  if (clean.length < PHRASE_MIN_LENGTH) {
    return { ok: false, error: `Phrase must be at least ${PHRASE_MIN_LENGTH} characters.` }
  }
  if (clean.length > PHRASE_MAX_LENGTH) {
    return { ok: false, error: `Phrase must be at most ${PHRASE_MAX_LENGTH} characters.` }
  }
  if (!supabase) return { ok: false, error: 'Offline: Supabase is not configured.' }
  try {
    const { error } = await supabase.from('custom_phrases').insert({
      phrase: clean,
      // Required by the table. A length label only; the engine picks pools itself.
      tier: clean.length <= 9 ? 'sprinter' : clean.length <= 15 ? 'normal' : 'brute',
      author_initials: sanitizeInitials(authorInitials),
    })
    if (error) {
      // 23505 = unique_violation
      if (error.code === '23505') return { ok: false, error: 'That phrase already haunts the alley.' }
      return { ok: false, error: error.message }
    }
    return { ok: true }
  } catch (err) {
    console.warn('[supabase] submitCustomPhrase failed', err)
    return { ok: false, error: 'Network error. Try again.' }
  }
}
