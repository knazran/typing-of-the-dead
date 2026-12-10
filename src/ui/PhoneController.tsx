// Phone-as-controller. Deliberately imports no three / scene / game code so phones load fast.
import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import { getOrCreatePlayerId } from '../supabase/client'
import {
  joinArcadeAsController,
  type ArcadeControllerLink,
  type ArcadeHapticKind,
  type ArcadeLinkStatus,
  type HostAssign,
  type HostSync,
} from '../supabase/realtime'
import './arcade.css'

const INCOMING_MS = 700

export function PhoneController(props: { roomCode: string }): JSX.Element {
  const { roomCode } = props
  const [status, setStatus] = useState<ArcadeLinkStatus>('connecting')
  const [assign, setAssign] = useState<HostAssign | null>(null)
  const [sync, setSync] = useState<HostSync | null>(null)
  const [flash, setFlash] = useState<{ kind: ArcadeHapticKind; n: number } | null>(null)
  const [incoming, setIncoming] = useState(false)
  const linkRef = useRef<ArcadeControllerLink | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  /** What the input held after the last input event, so each event sends only what was added. */
  const prevRef = useRef('')

  // Keep the whole controller inside the area above the on-screen keyboard. Android keeps the layout
  // viewport full height and scrolls the focused input into view, which pushed the word off screen.
  useEffect(() => {
    const vv = window.visualViewport
    const root = rootRef.current
    if (!vv || !root) return
    const fit = () => {
      root.style.height = `${vv.height}px`
      root.style.top = `${vv.offsetTop}px`
    }
    fit()
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    return () => {
      vv.removeEventListener('resize', fit)
      vv.removeEventListener('scroll', fit)
    }
  }, [])

  useEffect(() => {
    let incomingTimer: ReturnType<typeof setTimeout> | undefined
    const onHaptic = (kind: ArcadeHapticKind) => {
      if (kind === 'bite') navigator.vibrate?.([120, 40, 120])
      else if (kind === 'typo') navigator.vibrate?.([60, 30, 60])
      else navigator.vibrate?.(25)
      if (kind === 'attack') {
        setIncoming(true)
        clearTimeout(incomingTimer)
        incomingTimer = setTimeout(() => setIncoming(false), INCOMING_MS)
      } else {
        setFlash((f) => ({ kind, n: (f?.n ?? 0) + 1 }))
      }
    }
    // Deferred a tick so StrictMode's throwaway first mount never opens a channel.
    const start = setTimeout(() => {
      linkRef.current = joinArcadeAsController(roomCode, getOrCreatePlayerId(), {
        onAssign: setAssign,
        onSync: setSync,
        onHaptic: (msg) => onHaptic(msg.kind),
        onStatus: setStatus,
      })
    }, 0)
    return () => {
      clearTimeout(start)
      clearTimeout(incomingTimer)
      linkRef.current?.leave()
      linkRef.current = null
    }
  }, [roomCode])

  const clearInput = () => {
    if (inputRef.current) inputRef.current.value = ''
    prevRef.current = ''
  }

  // Android keyboards compose a whole word ("h", "he", "hel") and re-send it on every key. Clearing the
  // field mid-composition makes them drop or repeat letters, so the field is left alone while composing
  // and each event sends only the characters added since the previous one.
  const onInput = (e: FormEvent<HTMLInputElement>) => {
    const v = e.currentTarget.value
    const prev = prevRef.current
    let same = 0
    while (same < prev.length && same < v.length && prev[same] === v[same]) same++
    const added = v.slice(same).toUpperCase().replace(/[^A-Z0-9 -]/g, '')
    for (const ch of added) linkRef.current?.sendChar(ch)
    if ((e.nativeEvent as InputEvent).isComposing) prevRef.current = v
    else clearInput()
  }

  const focusInput = () => inputRef.current?.focus()
  const sendStart = () => linkRef.current?.sendStart()
  const sendSkip = () => linkRef.current?.sendSkip()
  const glyph = (s: string) =>
    s.split(' ').flatMap((part, i) => (i === 0 ? [part] : [<span key={i} className="arc-sp">␣</span>, part]))

  const seated = assign !== null && assign.slot !== 'SPECTATOR'
  const accent = assign?.slot === 'P1' ? 'arc-p1' : assign?.slot === 'P2' ? 'arc-p2' : ''
  const statusText =
    status === 'lost'
      ? '● LINK LOST'
      : !assign || status === 'connecting'
        ? '● LINKING...'
        : assign.slot === 'SPECTATOR'
          ? '● SPECTATING'
          : `● LINKED AS ${assign.slot}`

  let center: JSX.Element
  if (!seated) {
    center = (
      <div className="arc-msg">{assign ? 'SEATS FULL\nWATCH THE BIG SCREEN' : `ROOM ${roomCode.toUpperCase()}`}</div>
    )
  } else if (!sync) {
    center = (
      <button type="button" className="arc-btn" onClick={sendStart}>
        [ START ]
      </button>
    )
  } else if (!sync.alive) {
    center = (
      <>
        <div className="arc-big">GAME OVER</div>
        <button type="button" className="arc-btn arc-btn-big" onClick={sendStart}>
          [ PLAY AGAIN ]
        </button>
      </>
    )
  } else if (sync.lockedWord) {
    const w = sync.lockedWord
    center = (
      <>
        <div className="arc-word" style={{ fontSize: `min(14vw, calc(90vw / ${w.length}))` }}>
          <span className="arc-typed">{glyph(w.slice(0, sync.typedLen))}</span>
          <span className="arc-rest">{glyph(w.slice(sync.typedLen))}</span>
        </div>
        <button
          type="button"
          className="arc-skip"
          onPointerDown={(e) => {
            e.preventDefault()
            sendSkip()
          }}
        >
          [ SKIP ]
        </button>
      </>
    )
  } else {
    center = <div className="arc-msg">WAITING FOR A ZOMBIE</div>
  }

  return (
    <div ref={rootRef} className={`arc-phone ${accent}`}>
      <div className="arc-brand">QWERTY OF THE DEAD // CONTROLLER</div>
      <div className="arc-topbar">
        <span className={`arc-status ${status === 'lost' ? 'arc-lost' : ''}`}>{statusText}</span>
        <span className="arc-score">{String(sync?.score ?? 0).padStart(6, '0')}</span>
        <span className="arc-streak">STREAK {sync?.streak ?? 0}</span>
      </div>
      {incoming && <div className="arc-incoming">INCOMING</div>}
      <div className="arc-center">{center}</div>
      <div className="arc-tapzone" onClick={focusInput}>
        TAP TO TYPE
        <input
          ref={inputRef}
          className="arc-input"
          type="text"
          onInput={onInput}
          onCompositionEnd={clearInput}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="go"
          inputMode="text"
          aria-label="Type here"
        />
      </div>
      {flash && <div key={flash.n} className={`arc-flash arc-flash-${flash.kind}`} />}
    </div>
  )
}
