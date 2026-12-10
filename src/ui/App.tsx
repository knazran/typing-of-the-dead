import { useEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { createGame } from '../game/Game'
import { AlleyScene } from '../scene/AlleyScene'
import { BITE_Z, MAX_HP, SPAWN_Z } from '../game/types'
import type { GameApi, GameEvent, GameMode, GameState, SceneApi } from '../game/types'
import { getOrCreatePlayerId, isSupabaseConfigured } from '../supabase/client'
import {
  generateRoomCode,
  joinVersusRoom,
  normalizeRoomCode,
  subscribeGlobalPresence,
} from '../supabase/realtime'
import type { OpponentProgress, VersusRoom } from '../supabase/realtime'
import { fetchCustomPhrases } from '../supabase/db'
import { sfx } from '../audio/sfx'
import { Leaderboard } from './Leaderboard'
import { ScoreEntry } from './ScoreEntry'
import { CursePanel } from './CursePanel'
import { ArcadeHost } from './ArcadeHost'
import { publicOrigin } from './publicOrigin'

interface RunStats {
  id: number
  score: number
  kills: number
  bestStreak: number
  wpm: number
}

interface TagEntry {
  el: HTMLDivElement
  typed: number
}

type Versus =
  | { phase: 'idle' }
  | { phase: 'lobby'; code: string; rival: boolean }
  | { phase: 'countdown'; code: string; n: number }
  | { phase: 'playing'; code: string }
  | { phase: 'result'; code: string; won: boolean; rivalScore: number | null }

const pad = (n: number, len: number) => String(Math.floor(n)).padStart(len, '0')
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
const COUNTDOWN_MS = 700

const roomLink = (code: string) => `${publicOrigin()}${location.pathname}?room=${code}`

/** Nearest zombie's progress down the alley, 0 (clear) .. 1 (at the player). */
function dangerOf(s: GameState): number {
  let d = 0
  for (const z of s.zombies) d = Math.max(d, clamp01((z.z - SPAWN_Z) / (BITE_Z - SPAWN_Z)))
  return d
}

export function App() {
  const [mode, setMode] = useState<GameMode>('attract')
  const [over, setOver] = useState<RunStats | null>(null)
  const [versus, setVersusState] = useState<Versus>({ phase: 'idle' })
  const [online, setOnline] = useState(0)
  const [offline, setOffline] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  // Arcade TV Mode: phones type, this screen hosts. ArcadeHost drives the game while it is mounted.
  const [arcade, setArcadeState] = useState(false)
  const arcadeRef = useRef(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const tagsRef = useRef<HTMLDivElement>(null)
  const toastRef = useRef<HTMLDivElement>(null)
  const scoreRef = useRef<HTMLSpanElement>(null)
  const waveRef = useRef<HTMLSpanElement>(null)
  const streakRef = useRef<HTMLSpanElement>(null)
  const multRef = useRef<HTMLSpanElement>(null)
  const bestRef = useRef<HTMLSpanElement>(null)
  const hpRef = useRef<HTMLDivElement>(null)
  const rivalFillRef = useRef<HTMLDivElement>(null)
  const rivalTextRef = useRef<HTMLSpanElement>(null)

  const gameRef = useRef<GameApi | null>(null)
  const modeRef = useRef<GameMode>('attract')
  const overRef = useRef(false)
  const hitsRef = useRef(0)
  const runIdRef = useRef(0)
  const toastTimerRef = useRef(0)

  // Versus: one state machine, mirrored into a ref so event callbacks read the live phase.
  const versusRef = useRef<Versus>({ phase: 'idle' })
  const roomRef = useRef<VersusRoom | null>(null)
  const rivalRef = useRef<OpponentProgress | null>(null)
  const countdownRef = useRef(0)

  // Everything below reads refs and stable setters only, so first-render closures stay valid.
  const setVersus = (v: Versus) => {
    versusRef.current = v
    setVersusState(v)
  }

  const wpmOf = (s: GameState) => (s.time < 1 ? 0 : Math.round(hitsRef.current / 5 / (s.time / 60)))

  const statsNow = (): RunStats => {
    const s = gameRef.current!.state
    return { id: ++runIdRef.current, score: s.score, kills: s.kills, bestStreak: s.bestStreak, wpm: wpmOf(s) }
  }

  const toast = (text: string, red = false) => {
    const el = toastRef.current
    if (!el) return
    el.textContent = text
    el.classList.toggle('red', red)
    el.classList.remove('show')
    void el.offsetWidth // restart the CSS animation
    el.classList.add('show')
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => el.classList.remove('show'), 700)
  }

  const setArcade = (on: boolean) => {
    arcadeRef.current = on
    setArcadeState(on)
  }
  const exitArcade = () => {
    setArcade(false)
    startMode('attract')
  }

  const startMode = (m: GameMode) => {
    gameRef.current?.reset(m)
    hitsRef.current = 0
    modeRef.current = m
    overRef.current = false
    setMode(m)
    setOver(null)
  }

  const paintRival = (p: OpponentProgress | null) => {
    const fill = rivalFillRef.current
    const text = rivalTextRef.current
    const danger = clamp01(p?.danger ?? 0)
    if (fill) {
      fill.style.width = `${(danger * 100).toFixed(1)}%`
      fill.classList.toggle('mid', danger >= 0.5 && danger < 0.8)
      fill.classList.toggle('high', danger >= 0.8)
    }
    if (text) {
      const hp = Math.max(0, Math.min(MAX_HP, p?.hp ?? MAX_HP))
      text.textContent = `RIVAL ${pad(p?.score ?? 0, 6)} HP ${'■'.repeat(hp)}`
    }
  }

  const startVersusRun = (code: string) => {
    rivalRef.current = null
    startMode('versus')
    setVersus({ phase: 'playing', code })
    paintRival(null)
  }

  const beginCountdown = (code: string) => {
    clearTimeout(countdownRef.current)
    let n = 3
    setVersus({ phase: 'countdown', code, n })
    const tick = () => {
      n -= 1
      if (n > 0) {
        setVersus({ phase: 'countdown', code, n })
        countdownRef.current = window.setTimeout(tick, COUNTDOWN_MS)
      } else {
        startVersusRun(code)
      }
    }
    countdownRef.current = window.setTimeout(tick, COUNTDOWN_MS)
  }

  const finishVersus = (won: boolean, rivalScore: number | null) => {
    const v = versusRef.current
    if (v.phase !== 'playing') return
    setOver(statsNow())
    setVersus({ phase: 'result', code: v.code, won, rivalScore })
  }

  const backToLobby = (code: string) => {
    clearTimeout(countdownRef.current)
    if (modeRef.current !== 'attract') startMode('attract')
    setVersus({ phase: 'lobby', code, rival: false })
  }

  const joinRoom = (code: string) => {
    roomRef.current?.leave()
    const me = getOrCreatePlayerId()
    setVersus({ phase: 'lobby', code, rival: false })
    const room: VersusRoom = joinVersusRoom(code, me, {
      onOpponentState: (connected, opponentId) => {
        if (roomRef.current !== room) return
        const v = versusRef.current
        if (connected && opponentId) {
          if (v.phase !== 'lobby') return
          setVersus({ ...v, rival: true })
          // Broadcast is self:false, so the host must start itself as well.
          if (me < opponentId) {
            room.sendStart()
            beginCountdown(code)
          }
          return
        }
        if (v.phase === 'playing') finishVersus(true, rivalRef.current?.score ?? null)
        else if (v.phase === 'lobby') setVersus({ ...v, rival: false })
        else if (v.phase === 'countdown' || v.phase === 'result') backToLobby(code)
      },
      onOpponentProgress: (p) => {
        if (roomRef.current !== room || versusRef.current.phase !== 'playing') return
        rivalRef.current = p
        paintRival(p)
      },
      onAttack: ({ kind, count }) => {
        if (roomRef.current !== room || versusRef.current.phase !== 'playing') return
        for (let i = 0; i < count; i++) gameRef.current?.spawn(kind)
        sfx.attackWarning()
        toast(`INCOMING ${kind.toUpperCase()}`, true)
      },
      onStart: () => {
        if (roomRef.current !== room) return
        const p = versusRef.current.phase
        if (p === 'lobby' || p === 'result') beginCountdown(code)
      },
      onOpponentGameOver: (finalScore) => {
        if (roomRef.current !== room) return
        finishVersus(true, finalScore)
      },
    })
    roomRef.current = room
  }

  const openVersus = () => {
    if (!isSupabaseConfigured) {
      setOffline(true)
      return
    }
    const code = generateRoomCode()
    history.replaceState(null, '', `${location.pathname}?room=${code}`)
    joinRoom(code)
  }

  const leaveVersus = () => {
    clearTimeout(countdownRef.current)
    roomRef.current?.leave()
    roomRef.current = null
    rivalRef.current = null
    history.replaceState(null, '', location.pathname)
    setVersus({ phase: 'idle' })
    if (modeRef.current !== 'attract') startMode('attract')
  }

  const rematch = () => {
    const v = versusRef.current
    if (v.phase !== 'result') return
    roomRef.current?.sendStart()
    beginCountdown(v.code)
  }

  const copyLink = () => {
    const v = versusRef.current
    if (v.phase !== 'lobby') return
    void navigator.clipboard?.writeText(roomLink(v.code))
    setCopied(true)
  }

  // Game + scene + render loop. Everything per-frame goes through refs and direct DOM writes.
  useEffect(() => {
    const stage = stageRef.current!
    const tagLayer = tagsRef.current!
    const root = rootRef.current!

    // Fresh canvas per mount so a disposed WebGL context from a StrictMode remount is never reused.
    const canvas = document.createElement('canvas')
    canvas.className = 'stage-canvas'
    stage.appendChild(canvas)

    const game = createGame('attract')
    const scene: SceneApi = new AlleyScene(canvas)
    gameRef.current = game
    modeRef.current = 'attract'

    void fetchCustomPhrases().then((words) => game.addWords(words))

    const timers = new Set<number>()
    const later = (fn: () => void, ms: number) => {
      const t = window.setTimeout(() => {
        timers.delete(t)
        fn()
      }, ms)
      timers.add(t)
    }
    const flash = (cls: string, ms: number) => {
      root.classList.remove(cls)
      void root.offsetWidth // restart the CSS animation
      root.classList.add(cls)
      later(() => root.classList.remove(cls), ms)
    }

    let attractRestart = false
    const offScene = game.on((e) => scene.handleEvent(e))
    const offUi = game.on((e: GameEvent) => {
      const m = game.state.mode
      const live = m !== 'attract'
      const versusLive = m === 'versus' && versusRef.current.phase === 'playing'

      if (e.type === 'hit') {
        if (live) {
          hitsRef.current += 1
          sfx.keyClick(game.state.streak)
        }
      } else if (e.type === 'kill') {
        if (live) sfx.zombieKill(e.zombie.kind)
      } else if (e.type === 'typo') {
        flash('fx-typo', 120)
        if (live) sfx.typo()
      } else if (e.type === 'bite') {
        flash('fx-bite', 260)
      } else if (e.type === 'streak') {
        if (versusLive) {
          roomRef.current?.sendAttack(e.streak % 10 === 0 ? 'brute' : 'sprinter', 1)
          toast('ATTACK SENT')
        } else {
          toast(`STREAK x${e.streak}`)
        }
      } else if (e.type === 'gameover') {
        if (!live) {
          attractRestart = true
          return
        }
        sfx.gameOver()
        if (m === 'solo') {
          overRef.current = true
          setOver(statsNow())
        } else if (versusLive) {
          roomRef.current?.sendGameOver(game.state.score)
          finishVersus(false, rivalRef.current?.score ?? null)
        }
      }
    })

    const onResize = () => scene.resize(window.innerWidth, window.innerHeight)
    window.addEventListener('resize', onResize)
    onResize()

    const tags = new Map<number, TagEntry>()
    const seen = new Set<number>()
    const updateTags = (state: GameState) => {
      seen.clear()
      for (const z of state.zombies) {
        seen.add(z.id)
        let entry = tags.get(z.id)
        if (!entry) {
          const el = document.createElement('div')
          el.className = 'tag'
          tagLayer.appendChild(el)
          entry = { el, typed: -1 }
          tags.set(z.id, entry)
        }
        const el = entry.el
        if (entry.typed !== z.typed) {
          entry.typed = z.typed
          // Words are lowercase a-z and spaces only, so innerHTML is safe here.
          el.innerHTML = `<span class="typed">${z.word.slice(0, z.typed)}</span><span class="rest">${z.word.slice(z.typed)}</span>`
        }
        const a = scene.project(z)
        if (!a.visible) {
          el.style.display = 'none'
          continue
        }
        el.style.display = ''
        const s = 0.6 + 0.55 * Math.min(1, Math.max(0, a.proximity))
        el.style.transform = `translate(-50%, -100%) translate(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px) scale(${s.toFixed(3)})`
        el.style.zIndex = String(Math.round(a.proximity * 1000))
        el.classList.toggle('locked', z.id === state.targetId)
        el.classList.toggle('locked-p2', z.id === state.p2?.targetId)
        el.classList.toggle('danger', a.proximity > 0.75)
      }
      for (const [id, entry] of tags) {
        if (!seen.has(id)) {
          entry.el.remove()
          tags.delete(id)
        }
      }
    }

    const hpBlocks = Array.from(hpRef.current!.children) as HTMLElement[]
    const updateHud = (s: GameState) => {
      scoreRef.current!.textContent = pad(s.score, 6)
      waveRef.current!.textContent = pad(s.wave, 2)
      streakRef.current!.textContent = pad(s.streak, 3)
      multRef.current!.textContent = `x${1 + Math.floor(s.streak / 5)}`
      bestRef.current!.textContent = pad(s.bestStreak, 3)
      for (let i = 0; i < hpBlocks.length; i++) hpBlocks[i].classList.toggle('on', i < s.hp)
    }

    let raf = 0
    let last = performance.now()
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      // A versus board freezes outside 'playing' (result, rematch countdown) but keeps rendering.
      const frozen = modeRef.current === 'versus' && versusRef.current.phase !== 'playing'
      if (!frozen) game.update(dt)
      if (attractRestart) {
        attractRestart = false
        game.reset('attract')
      }
      scene.sync(game.state, dt)
      scene.render()
      updateTags(game.state)
      updateHud(game.state)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      offScene()
      offUi()
      for (const t of timers) clearTimeout(t)
      clearTimeout(toastTimerRef.current)
      scene.dispose()
      canvas.remove()
      for (const entry of tags.values()) entry.el.remove()
      tags.clear()
      root.classList.remove('fx-typo', 'fx-bite')
      gameRef.current = null
    }
  }, [])

  // Supabase: presence, ?room= auto-join, versus progress feed.
  // Joining is deferred one tick so StrictMode's mount/unmount/mount never opens two channels on one topic.
  useEffect(() => {
    let stopPresence = () => {}
    const boot = window.setTimeout(() => {
      stopPresence = subscribeGlobalPresence(getOrCreatePlayerId(), setOnline)
      const code = normalizeRoomCode(new URLSearchParams(location.search).get('room') ?? '')
      if (code.length === 4) {
        if (isSupabaseConfigured) joinRoom(code)
        else setOffline(true)
      }
    }, 0)

    const feed = window.setInterval(() => {
      const room = roomRef.current
      const game = gameRef.current
      if (!room || !game || versusRef.current.phase !== 'playing') return
      const s = game.state
      room.sendProgress({ score: s.score, hp: s.hp, streak: s.streak, wpm: wpmOf(s), danger: dangerOf(s) })
    }, 200)

    return () => {
      clearTimeout(boot)
      clearInterval(feed)
      clearTimeout(countdownRef.current)
      stopPresence()
      roomRef.current?.leave()
      roomRef.current = null
      versusRef.current = { phase: 'idle' }
    }
  }, [])

  // Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const typeKey = () => {
        const k = e.key.toLowerCase()
        if (k === ' ' || (k.length === 1 && k >= 'a' && k <= 'z')) {
          if (k === ' ') e.preventDefault()
          gameRef.current?.typeChar(k)
        }
      }

      if (arcadeRef.current) {
        if (e.key === 'Escape') exitArcade()
        return
      }

      const v = versusRef.current
      if (v.phase !== 'idle') {
        if (e.key === 'Escape') leaveVersus()
        else if (v.phase === 'result' && e.key === 'Enter') {
          e.preventDefault()
          rematch()
        } else if (v.phase === 'playing') typeKey()
        return
      }

      const m = modeRef.current
      if (e.key === 'Escape') {
        if (m !== 'attract') startMode('attract')
        return
      }
      if (m === 'attract') {
        if (e.key === 'Enter' || e.key === '1') {
          e.preventDefault()
          startMode('solo')
        }
        return
      }
      if (m === 'solo') {
        if (overRef.current) {
          if (e.key === 'Enter') {
            e.preventDefault()
            startMode('solo')
          }
          return
        }
        typeKey()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!offline) return
    const t = window.setTimeout(() => setOffline(false), 2500)
    return () => clearTimeout(t)
  }, [offline])

  useEffect(() => {
    if (!copied) return
    const t = window.setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const blurAnd = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur()
    fn()
  }

  const bumpBoard = () => setRefreshKey((k) => k + 1)
  const onAttract = mode === 'attract' && !arcade && (versus.phase === 'idle' || versus.phase === 'lobby')

  return (
    <div ref={rootRef} className={`app mode-${mode}${arcade ? ' arcade' : ''}`}>
      <div ref={stageRef} className="stage" />
      <div ref={tagsRef} className="tags" />
      <div className="flash" />
      <div className="crt" />

      <div className="hud">
        <div className="hud-tl">
          <div className="stat">
            <span className="label">SCORE</span>
            <span ref={scoreRef} className="value big">000000</span>
          </div>
          <div className="stat">
            <span className="label">WAVE</span>
            <span ref={waveRef} className="value">01</span>
          </div>
        </div>

        <div className="hud-tr">
          <div className="stat right">
            <span className="label">STREAK</span>
            <span className="value big">
              <span ref={streakRef}>000</span> <span ref={multRef} className="mult">x1</span>
            </span>
          </div>
          <div className="stat right">
            <span className="label">BEST</span>
            <span ref={bestRef} className="value">000</span>
          </div>
        </div>

        {mode === 'versus' && (
          <div className="rival">
            <span className="label">RIVAL DANGER</span>
            <div className="rival-bar">
              <div ref={rivalFillRef} className="rival-fill" />
            </div>
            <span ref={rivalTextRef} className="rival-text">
              RIVAL 000000 HP {'■'.repeat(MAX_HP)}
            </span>
          </div>
        )}

        <div className="hud-bl">
          <span className="label">HP</span>
          <div ref={hpRef} className="hp">
            {Array.from({ length: MAX_HP }, (_, i) => (
              <i key={i} className="on" />
            ))}
          </div>
        </div>

        {isSupabaseConfigured && online > 0 && <div className="online">ONLINE {pad(online, 2)}</div>}

        <div ref={toastRef} className="toast" />
      </div>

      {arcade && gameRef.current && <ArcadeHost game={gameRef.current} onExit={exitArcade} />}

      {mode === 'attract' && !arcade && versus.phase !== 'countdown' && (
        <>
          <div className="attract-title">
            <h1>SEGFAULT ALLEY</h1>
            <p className="tagline">TYPE OR BE DEPRECATED</p>
          </div>
          <div className="demo-label">DEMO PLAY</div>
        </>
      )}

      {onAttract && (
        <>
          <div className="side side-left">
            <Leaderboard refreshKey={refreshKey} />
          </div>
          <div className="side side-right">
            <CursePanel onCurse={(p) => gameRef.current?.addWords([p])} />
          </div>
        </>
      )}

      {mode === 'attract' && !arcade && versus.phase === 'idle' && (
        <div className="attract-menu">
          <div className="buttons">
            <button className="arcade-btn" onClick={blurAnd(() => startMode('solo'))}>
              [ SOLO HORDE ]
            </button>
            <button className="arcade-btn" onClick={blurAnd(openVersus)}>
              [ 1V1 VERSUS ]
            </button>
            <button className="arcade-btn" onClick={blurAnd(() => setArcade(true))}>
              [ PHONE ARCADE ]
            </button>
          </div>
          {offline ? (
            <p className="notice">VERSUS OFFLINE — SET SUPABASE ENV</p>
          ) : (
            <p className="press blink">PRESS ENTER</p>
          )}
        </div>
      )}

      {versus.phase === 'lobby' && (
        <div className="lobby">
          <span className="lobby-room">
            ROOM <b>{versus.code}</b>
          </span>
          <button className="arcade-btn" onClick={blurAnd(copyLink)}>
            {copied ? '[ COPIED ]' : '[ COPY LINK ]'}
          </button>
          {versus.rival ? (
            <span className="lobby-status ok">RIVAL FOUND</span>
          ) : (
            <span className="lobby-status blink">WAITING FOR RIVAL...</span>
          )}
          <span className="lobby-hint">ESC TO LEAVE</span>
        </div>
      )}

      {versus.phase === 'countdown' && (
        <div key={versus.n} className="countdown">
          {versus.n}
        </div>
      )}

      {mode === 'solo' && over && (
        <div className="gameover">
          <div className="over-cols">
            <div className="over-main">
              <h2>CONNECTION TERMINATED</h2>
              <dl>
                <dt>SCORE</dt>
                <dd>{pad(over.score, 6)}</dd>
                <dt>KILLS</dt>
                <dd>{pad(over.kills, 3)}</dd>
                <dt>BEST STREAK</dt>
                <dd>{pad(over.bestStreak, 3)}</dd>
                <dt>WPM</dt>
                <dd>{pad(over.wpm, 3)}</dd>
              </dl>
              <div className="over-entry">
                <ScoreEntry
                  key={over.id}
                  score={over.score}
                  wpm={over.wpm}
                  maxStreak={over.bestStreak}
                  mode="solo"
                  onSubmitted={bumpBoard}
                />
              </div>
              <div className="buttons">
                <button className="arcade-btn" onClick={blurAnd(() => startMode('solo'))}>
                  [ RETRY ]
                </button>
                <button className="arcade-btn" onClick={blurAnd(() => startMode('attract'))}>
                  [ TITLE ]
                </button>
              </div>
              <p className="hint">ENTER RETRY · ESC TITLE</p>
            </div>
            <div className="over-board">
              <Leaderboard refreshKey={refreshKey} />
            </div>
          </div>
        </div>
      )}

      {versus.phase === 'result' && over && (
        <div className={`gameover ${versus.won ? 'won' : ''}`}>
          <div className="over-cols">
            <div className="over-main">
              <h2>{versus.won ? 'RIVAL DEPRECATED — YOU WIN' : 'YOU WERE DEPRECATED'}</h2>
              <dl>
                <dt>YOU</dt>
                <dd>{pad(over.score, 6)}</dd>
                <dt>RIVAL</dt>
                <dd>{versus.rivalScore === null ? '------' : pad(versus.rivalScore, 6)}</dd>
                <dt>WPM</dt>
                <dd>{pad(over.wpm, 3)}</dd>
              </dl>
              <div className="over-entry">
                <ScoreEntry
                  key={over.id}
                  score={over.score}
                  wpm={over.wpm}
                  maxStreak={over.bestStreak}
                  mode="versus"
                  onSubmitted={bumpBoard}
                />
              </div>
              <div className="buttons">
                <button className="arcade-btn" onClick={blurAnd(rematch)}>
                  [ REMATCH ]
                </button>
                <button className="arcade-btn" onClick={blurAnd(leaveVersus)}>
                  [ TITLE ]
                </button>
              </div>
              <p className="hint">ENTER REMATCH · ESC TITLE</p>
            </div>
            <div className="over-board">
              <Leaderboard refreshKey={refreshKey} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
