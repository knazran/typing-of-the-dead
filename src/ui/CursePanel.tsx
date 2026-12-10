import { useEffect, useRef, useState } from 'react'
import { isSupabaseConfigured } from '../supabase/client'
import { PHRASE_MAX_LENGTH, sanitizePhrase, submitCustomPhrase } from '../supabase/db'
import { filterInitials, loadInitials, saveInitials } from './ScoreEntry'
import './panels.css'

type Feedback = { kind: 'ok' | 'err'; text: string } | null

function filterPhrase(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z ]/g, '').replace(/ +/g, ' ')
}

export function CursePanel({ onCurse }: { onCurse: (phrase: string) => void }) {
  const [phrase, setPhrase] = useState('')
  const [initials, setInitials] = useState(loadInitials)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const flash = (text: string) => {
    setFeedback({ kind: 'ok', text })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setFeedback(null), 3000)
  }

  const submit = async () => {
    if (busy) return
    const clean = sanitizePhrase(phrase)
    if (initials) saveInitials(initials)

    if (!isSupabaseConfigured) {
      if (!clean) return
      onCurse(clean)
      setPhrase('')
      flash('CURSED (LOCAL ONLY)')
      return
    }

    setBusy(true)
    const result = await submitCustomPhrase(clean, initials)
    setBusy(false)
    if (result.ok) {
      onCurse(clean)
      setPhrase('')
      flash(`CURSED: ${clean}`)
    } else {
      window.clearTimeout(timer.current)
      setFeedback({ kind: 'err', text: result.error ?? 'CURSE FAILED' })
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter') void submit()
  }

  return (
    <div className="pnl pnl-curse">
      <div className="pnl-head">CURSE THE ALLEY</div>
      <div className="pnl-help">YOUR PHRASE BECOMES A ZOMBIE</div>
      <div className="pnl-form">
        <input
          className="pnl-input"
          value={phrase}
          maxLength={PHRASE_MAX_LENGTH}
          placeholder="LUKEWARM MILK"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setPhrase(filterPhrase(e.target.value))}
          onKeyDown={onKeyDown}
        />
        <div className="pnl-line">
          <input
            className="pnl-input pnl-initials"
            value={initials}
            maxLength={3}
            placeholder="AAA"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setInitials(filterInitials(e.target.value))}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="pnl-btn" disabled={busy} onClick={() => void submit()}>
            [ CURSE ]
          </button>
        </div>
        {feedback && (
          <div className={feedback.kind === 'ok' ? 'pnl-msg pnl-ok' : 'pnl-msg pnl-err'}>
            {feedback.text}
          </div>
        )}
      </div>
    </div>
  )
}
