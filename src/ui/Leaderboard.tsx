import { useEffect, useState } from 'react'
import { fetchLeaderboard, type ArcadeScore } from '../supabase/db'
import './panels.css'

function ordinal(n: number): string {
  const mod100 = n % 100
  if (mod100 >= 11 && mod100 <= 13) return `${n}TH`
  switch (n % 10) {
    case 1:
      return `${n}ST`
    case 2:
      return `${n}ND`
    case 3:
      return `${n}RD`
    default:
      return `${n}TH`
  }
}

export function Leaderboard({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<ArcadeScore[] | null>(null)

  useEffect(() => {
    let cancelled = false
    setRows(null)
    fetchLeaderboard(8).then((data) => {
      if (!cancelled) setRows(data)
    })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  return (
    <div className="pnl pnl-board">
      <div className="pnl-head">HIGH SCORES</div>
      {rows === null ? (
        <div className="pnl-msg">LOADING...</div>
      ) : rows.length === 0 ? (
        <div className="pnl-msg pnl-err">NO SIGNAL</div>
      ) : (
        <ol className="pnl-rows">
          {rows.map((row, i) => (
            <li key={row.id} className={i === 0 ? 'pnl-row pnl-row-top' : 'pnl-row'}>
              <span>{ordinal(i + 1)}</span>
              <span>{row.initials}</span>
              <span className="pnl-score">{String(row.score).padStart(6, '0')}</span>
              <span className="pnl-v">{row.mode === 'versus' ? 'V' : ''}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
