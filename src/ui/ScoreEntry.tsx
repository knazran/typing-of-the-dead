import { useEffect, useRef, useState } from 'react'
import { isSupabaseConfigured } from '../supabase/client'
import { submitScore, type ScoreMode } from '../supabase/db'
import './panels.css'

export const INITIALS_KEY = 'qwerty-of-the-dead:initials'

export function filterInitials(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3)
}

export function loadInitials(): string {
  try {
    return filterInitials(localStorage.getItem(INITIALS_KEY) ?? '')
  } catch {
    return ''
  }
}

export function saveInitials(initials: string): void {
  try {
    localStorage.setItem(INITIALS_KEY, initials)
  } catch {
    // storage blocked: ignore
  }
}

type Status = 'idle' | 'saving' | 'saved' | 'failed'

export function ScoreEntry(props: {
  score: number
  wpm: number
  maxStreak: number
  mode: ScoreMode
  onSubmitted: () => void
  /** The focused initials box would swallow the game-over shortcuts: Esc, and Enter with no initials. */
  onEscape?: () => void
  onEmptyEnter?: () => void
}) {
  const [initials, setInitials] = useState(loadInitials)
  const [status, setStatus] = useState<Status>('idle')
  const submitted = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Focus late: the last frantic keystrokes of a run must not land in the initials box.
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 700)
    return () => clearTimeout(t)
  }, [])

  if (!isSupabaseConfigured) {
    return (
      <div className="pnl">
        <div className="pnl-msg pnl-err">LEADERBOARD OFFLINE</div>
      </div>
    )
  }

  const submit = async () => {
    if (submitted.current || initials.length === 0) return
    submitted.current = true
    setStatus('saving')
    saveInitials(initials)
    const ok = await submitScore({
      initials,
      score: props.score,
      wpm: props.wpm,
      maxStreak: props.maxStreak,
      mode: props.mode,
    })
    if (ok) {
      setStatus('saved')
      props.onSubmitted()
    } else {
      // allow a retry after a failed save
      submitted.current = false
      setStatus('failed')
    }
  }

  if (status === 'saved') {
    return (
      <div className="pnl">
        <div className="pnl-msg pnl-ok">
          SAVED — {initials.padEnd(3, 'A')} {String(props.score).padStart(6, '0')}
        </div>
      </div>
    )
  }

  return (
    <div className="pnl">
      <div className="pnl-head">ENTER INITIALS</div>
      <div className="pnl-line">
        <input
          className="pnl-input pnl-initials"
          value={initials}
          maxLength={3}
          ref={inputRef}
          spellCheck={false}
          autoComplete="off"
          disabled={status === 'saving'}
          onChange={(e) => setInitials(filterInitials(e.target.value))}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') props.onEscape?.()
            else if (e.key === 'Enter') {
              if (initials.length === 0) props.onEmptyEnter?.()
              else void submit()
            }
          }}
        />
        <button
          type="button"
          className="pnl-btn"
          disabled={status === 'saving' || initials.length === 0}
          onClick={() => void submit()}
        >
          [ SAVE ]
        </button>
      </div>
      {status === 'saving' && <div className="pnl-msg">SAVING...</div>}
      {status === 'failed' && <div className="pnl-msg pnl-err">SAVE FAILED</div>}
    </div>
  )
}
