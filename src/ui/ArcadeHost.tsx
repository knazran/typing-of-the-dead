// Arcade TV mode host: this screen runs the game, 1-2 phones type over Supabase Realtime Broadcast.
import { useEffect, useRef, useState, type JSX } from 'react'
import { toDataURL } from 'qrcode'
import type { GameApi, PlayerIndex, PlayerState } from '../game/types'
import { getOrCreatePlayerId, isSupabaseConfigured } from '../supabase/client'
import { generateRoomCode, joinArcadeAsHost, type ArcadeHapticKind, type ArcadeHostLink } from '../supabase/realtime'
import './arcade.css'
import { publicOrigin } from './publicOrigin'

const SEAT_NAMES = ['P1', 'P2'] as const
const SEAT_COLORS = ['#5dff4f', '#35e0ff'] as const
const SPECTATOR_COLOR = '#e8e6d9'
const QR_BIG = 220
const QR_SMALL = 110

type Seats = [string | null, string | null]

function pad6(n: number): string {
  return String(n).padStart(6, '0')
}

export function ArcadeHost(props: { game: GameApi; onExit: () => void }): JSX.Element {
  const { game, onExit } = props
  const [roomCode] = useState(generateRoomCode)
  const controllerUrl = `${publicOrigin()}/?controller=${roomCode}`
  const [qr, setQr] = useState<string | null>(null)
  const [seated, setSeated] = useState<[boolean, boolean]>([false, false])
  const [everJoined, setEverJoined] = useState(false)
  const [qrHidden, setQrHidden] = useState(false)
  const scoreRefs = useRef<(HTMLSpanElement | null)[]>([null, null])
  const streakRefs = useRef<(HTMLSpanElement | null)[]>([null, null])
  const stripRefs = useRef<(HTMLDivElement | null)[]>([null, null])
  const overRef = useRef<HTMLDivElement>(null)
  const overScoresRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void toDataURL(controllerUrl, { margin: 1, scale: 6 }).then((data) => {
      if (!cancelled) setQr(data)
    })
    return () => {
      cancelled = true
    }
  }, [roomCode])

  useEffect(() => {
    const seats: Seats = [null, null]
    const everPresent = new Set<string>()
    let link: ArcadeHostLink | null = null

    const publishSeats = () => setSeated([seats[0] !== null, seats[1] !== null])
    const seatOf = (id: string) => seats.indexOf(id) as -1 | PlayerIndex
    const playerState = (i: PlayerIndex): PlayerState | null => (i === 0 ? game.state : game.state.p2)

    const syncPlayer = (i: PlayerIndex) => {
      const id = seats[i]
      const p = playerState(i)
      if (!id || !p || !link) return
      const s = game.state
      const target = p.targetId === null ? undefined : s.zombies.find((z) => z.id === p.targetId)
      link.sendSync({
        playerId: id,
        lockedWord: target ? target.word.toUpperCase() : null,
        typedLen: target?.typed ?? 0,
        streak: p.streak,
        score: p.score,
        alive: !s.over,
      })
    }
    const syncAll = () => {
      syncPlayer(0)
      syncPlayer(1)
    }
    const haptic = (i: PlayerIndex, kind: ArcadeHapticKind) => {
      const id = seats[i]
      if (id) link?.sendHaptic({ playerId: id, kind })
    }
    const startRound = () => {
      game.reset('arcade', seats[1] ? 2 : 1)
      syncAll()
    }

    const off = game.on((e) => {
      switch (e.type) {
        case 'kill': {
          const strip = stripRefs.current[e.player]
          if (strip) {
            strip.classList.remove('arc-punch')
            void strip.offsetWidth // restart the CSS animation
            strip.classList.add('arc-punch')
          }
          haptic(e.player, e.type)
          syncAll()
          break
        }
        case 'typo':
          haptic(e.player, e.type)
          syncAll()
          break
        case 'bite':
          haptic(0, 'bite')
          haptic(1, 'bite')
          syncAll()
          break
        case 'hit':
        case 'lock':
        case 'gameover':
          syncAll()
          break
        case 'streak':
          if (game.state.mode !== 'arcade') break
          haptic(0, 'attack')
          haptic(1, 'attack')
          game.spawn(e.streak % 10 === 0 ? 'brute' : 'sprinter')
          break
      }
    })

    // Deferred a tick so StrictMode's throwaway first mount never opens a channel.
    const start = setTimeout(() => {
      link = joinArcadeAsHost(roomCode, getOrCreatePlayerId(), {
        onJoin: ({ playerId }) => {
          let i = seatOf(playerId)
          if (i === -1) i = seats.indexOf(null) as -1 | PlayerIndex
          if (i === -1) {
            link?.sendAssign({ playerId, slot: 'SPECTATOR', color: SPECTATOR_COLOR })
            return
          }
          seats[i] = playerId
          publishSeats()
          setEverJoined(true)
          link?.sendAssign({ playerId, slot: SEAT_NAMES[i], color: SEAT_COLORS[i] })
          if (game.state.mode !== 'arcade') return startRound()
          if (i === 1) game.joinP2()
          syncAll()
        },
        onChar: ({ playerId, char }) => {
          const i = seatOf(playerId)
          const ch = char.toLowerCase()
          if (i !== -1 && /^[a-z ]$/.test(ch)) game.typeChar(ch, i)
        },
        onStart: ({ playerId }) => {
          if (seatOf(playerId) === -1) return
          if (game.state.mode !== 'arcade' || game.state.over) startRound()
        },
        onSkip: ({ playerId }) => {
          const i = seatOf(playerId)
          if (i === -1 || game.state.mode !== 'arcade' || game.state.over) return
          game.skipTarget(i)
          syncAll()
        },
        onPresence: (phoneIds) => {
          // Only free a seat once that phone has been seen in presence, so a join that races its own track() is kept.
          for (const id of phoneIds) everPresent.add(id)
          let changed = false
          for (const i of [0, 1] as const) {
            const id = seats[i]
            if (id && everPresent.has(id) && !phoneIds.includes(id)) {
              seats[i] = null
              everPresent.delete(id)
              changed = true
            }
          }
          if (changed) publishSeats()
        },
      })
    }, 0)

    let raf = 0
    const frame = () => {
      raf = requestAnimationFrame(frame)
      const s = game.state
      for (const i of [0, 1] as const) {
        const p = playerState(i)
        const score = scoreRefs.current[i]
        const streak = streakRefs.current[i]
        if (score) score.textContent = pad6(p?.score ?? 0)
        if (streak) streak.textContent = `STREAK ${p?.streak ?? 0}`
      }
      const over = s.mode === 'arcade' && s.over
      if (overRef.current) overRef.current.style.display = over ? '' : 'none'
      if (over && overScoresRef.current) {
        overScoresRef.current.textContent = `P1 ${pad6(s.score)}${s.p2 ? `   P2 ${pad6(s.p2.score)}` : ''}`
      }
    }
    raf = requestAnimationFrame(frame)

    return () => {
      clearTimeout(start)
      cancelAnimationFrame(raf)
      off()
      link?.leave()
    }
  }, [game, roomCode])

  const qrSize = everJoined ? QR_SMALL : QR_BIG

  return (
    <div className="arc-layer">
      <button type="button" className="arc-exit" onClick={onExit}>
        [ EXIT ]
      </button>

      {isSupabaseConfigured ? (
        <div className="arc-badge">
          {!qrHidden && qr && <img className="arc-qr" src={qr} width={qrSize} height={qrSize} alt="Controller QR code" />}
          <div className="arc-room">ROOM {roomCode}</div>
          {!qrHidden && <div className="arc-scan">SCAN TO PLAY</div>}
          {!qrHidden && <div className="arc-url">{controllerUrl.replace(/^https?:\/\//, '')}</div>}
          <button type="button" className="arc-toggle" onClick={() => setQrHidden((h) => !h)}>
            {qrHidden ? '[ SHOW QR ]' : '[ HIDE QR ]'}
          </button>
        </div>
      ) : (
        <div className="arc-offline">ARCADE OFFLINE</div>
      )}

      <div className="arc-over" ref={overRef} style={{ display: 'none' }}>
        <div className="arc-over-title">GAME OVER — PRESS START ON YOUR PHONE</div>
        <div className="arc-over-scores" ref={overScoresRef} />
      </div>

      <div className="arc-strips">
        {([0, 1] as const).map((i) => (
          <div
            key={i}
            className={`arc-strip arc-p${i + 1}`}
            ref={(el) => {
              stripRefs.current[i] = el
            }}
          >
            <span className="arc-strip-name">{SEAT_NAMES[i]}</span>
            {seated[i] ? (
              <>
                <span
                  className="arc-strip-score"
                  ref={(el) => {
                    scoreRefs.current[i] = el
                  }}
                >
                  000000
                </span>
                <span
                  className="arc-strip-streak"
                  ref={(el) => {
                    streakRefs.current[i] = el
                  }}
                >
                  STREAK 0
                </span>
              </>
            ) : (
              <span className="arc-strip-wait">WAITING FOR PHONE</span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
