import { useEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { createGame } from '../game/Game'
import { AlleyScene } from '../scene/AlleyScene'
import { BITE_Z, MAX_HP, SPAWN_Z } from '../game/types'
import type { GameApi, GameEvent, GameMode, GameState, PlayerIndex, SceneApi } from '../game/types'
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
  /** Last projected anchor while visible, for the kill score pop. */
  x?: number
  y?: number
}

const MAX_POPS = 8

/** Restart a one-shot CSS animation class on an element. */
function restartClass(el: Element | null | undefined, cls: string) {
  if (!el) return
  el.classList.remove(cls)
  void (el as HTMLElement).offsetWidth
  el.classList.add(cls)
}

function streakCallout(n: number): string {
  if (n >= 25) return 'TYPING STREAK'
  if (n >= 20) return '10X DEVELOPER'
  if (n >= 15) return 'SHIPPING IT'
  if (n >= 10) return 'CLEAN CODE'
  return 'NICE'
}

function multTier(mult: number): string {
  if (mult >= 5) return 'x5'
  if (mult >= 3) return 'x3'
  if (mult === 2) return 'x2'
  return 'x1'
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
  const dangerRef = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<GameMode>('attract')
  const [over, setOver] = useState<RunStats | null>(null)
  const [versus, setVersusState] = useState<Versus>({ phase: 'idle' })
  const [online, setOnline] = useState(0)
  const [offline, setOffline] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [muted, setMuted] = useState(sfx.isMuted())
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

  const startSolo = () => {
    sfx.start()
    startMode('solo')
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
    sfx.start()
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

    const tags = new Map<number, TagEntry>()
    const seen = new Set<number>()
    const hpBlocks = Array.from(hpRef.current!.children) as HTMLElement[]

    // Score pops: a fixed pool, reused round-robin, so at most MAX_POPS are ever live.
    const pops: HTMLDivElement[] = []
    for (let i = 0; i < MAX_POPS; i++) {
      const el = document.createElement('div')
      el.className = 'pop'
      tagLayer.appendChild(el)
      pops.push(el)
    }
    let nextPop = 0
    const spawnPop = (x: number, y: number, points: number, player: PlayerIndex) => {
      const el = pops[nextPop]
      nextPop = (nextPop + 1) % MAX_POPS
      el.textContent = `+${points}`
      el.style.left = `${x.toFixed(1)}px`
      el.style.top = `${y.toFixed(1)}px`
      el.classList.toggle('p2', player === 1)
      restartClass(el, 'show')
    }
    const scoreOf = (player: PlayerIndex) => (player === 0 ? game.state.score : (game.state.p2?.score ?? 0))
    const prevScore = [0, 0]

    let attractRestart = false
    const offScene = game.on((e) => scene.handleEvent(e))
    const offUi = game.on((e: GameEvent) => {
      const m = game.state.mode
      const live = m !== 'attract'
      const versusLive = m === 'versus' && versusRef.current.phase === 'playing'
      // Score delta since the previous event; on a kill that is the kill bonus (the last hit already counted).
      const points = e.type === 'kill' ? scoreOf(e.player) - prevScore[e.player] : 0
      prevScore[0] = scoreOf(0)
      prevScore[1] = scoreOf(1)

      if (e.type === 'hit') {
        const el = tags.get(e.zombie.id)?.el
        el?.classList.remove('shake')
        restartClass(el, 'punch')
        if (live) {
          hitsRef.current += 1
          sfx.keyClick(game.state.streak)
          if (e.zombie.typed === 1) sfx.lock()
        }
      } else if (e.type === 'kill') {
        const entry = tags.get(e.zombie.id)
        if (entry && entry.x !== undefined && entry.y !== undefined && points > 0) {
          spawnPop(entry.x, entry.y, points, e.player)
        }
        if (live) sfx.zombieKill(e.zombie.kind)
      } else if (e.type === 'typo') {
        const lockedId = e.player === 0 ? game.state.targetId : (game.state.p2?.targetId ?? null)
        const el = lockedId === null ? undefined : tags.get(lockedId)?.el
        el?.classList.remove('punch')
        restartClass(el, 'shake')
        flash('fx-typo', 120)
        if (live) sfx.typo()
      } else if (e.type === 'bite') {
        flash('fx-bite', 260)
        restartClass(hpBlocks[game.state.hp], 'lost')
        if (live) sfx.bite()
      } else if (e.type === 'streak') {
        if (e.player === 0) restartClass(streakRef.current?.parentElement, 'punch')
        if (live) sfx.streak(e.streak)
        if (versusLive) {
          roomRef.current?.sendAttack(e.streak % 10 === 0 ? 'brute' : 'sprinter', 1)
          toast('ATTACK SENT')
        } else if (live) {
          // Not in the title-screen demo, where the call-out lands on the tagline.
          toast(`${streakCallout(e.streak)} x${e.streak}`)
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

    const updateTags = (state: GameState) => {
      seen.clear()
      for (const z of state.zombies) {
        seen.add(z.id)
        let entry = tags.get(z.id)
        if (!entry) {
          const el = document.createElement('div')
          el.className = 'tag'
          // Drop the one-shot classes once they finish so the danger blink animation comes back.
          el.addEventListener('animationend', (ev) => {
            if (ev.animationName === 'tag-punch') el.classList.remove('punch')
            if (ev.animationName === 'tag-shake') el.classList.remove('shake')
          })
          tagLayer.appendChild(el)
          entry = { el, typed: -1 }
          tags.set(z.id, entry)
        }
        const el = entry.el
        if (entry.typed !== z.typed) {
          entry.typed = z.typed
          // Words are lowercase a-z and spaces only, so innerHTML is safe here.
          const sp = (w: string) => w.replace(/ /g, '<span class="sp">␣</span>')
          el.innerHTML = `<span class="typed">${sp(z.word.slice(0, z.typed))}</span><span class="rest">${sp(z.word.slice(z.typed))}</span>`
        }
        const a = scene.project(z)
        if (!a.visible) {
          el.style.display = 'none'
          continue
        }
        el.style.display = ''
        entry.x = a.x
        entry.y = a.y
        const s = 0.6 + 0.55 * Math.min(1, Math.max(0, a.proximity))
        // Position and size use the individual translate/scale properties so the CSS punch/shake
        // animations can own `transform` without fighting this per-frame write.
        el.style.translate = `calc(${a.x.toFixed(1)}px - 50%) calc(${a.y.toFixed(1)}px - 100%)`
        el.style.scale = s.toFixed(3)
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

    const hpBox = hpRef.current!.parentElement!
    let shownScore = 0
    let lastTier = ''
    const updateHud = (s: GameState, dt: number) => {
      // Displayed score eases toward the real one (~98% in 200ms); resets snap down.
      if (s.score < shownScore) shownScore = s.score
      else shownScore += (s.score - shownScore) * (1 - Math.exp(-dt / 0.05))
      if (s.score - shownScore < 0.5) shownScore = s.score
      scoreRef.current!.textContent = pad(Math.round(shownScore), 6)
      waveRef.current!.textContent = pad(s.wave, 2)
      streakRef.current!.textContent = pad(s.streak, 3)
      const mult = 1 + Math.floor(s.streak / 5)
      multRef.current!.textContent = `x${mult}`
      const tier = multTier(mult)
      if (tier !== lastTier) {
        lastTier = tier
        multRef.current!.dataset.tier = tier
      }
      bestRef.current!.textContent = pad(s.bestStreak, 3)
      for (let i = 0; i < hpBlocks.length; i++) hpBlocks[i].classList.toggle('on', i < s.hp)
      hpBox.classList.toggle('low', s.hp <= 2)
    }

    let raf = 0
    let nextBeat = 0
    const updateDanger = (state: GameState, frozen: boolean, now: number) => {
      const edge = dangerRef.current
      const live = modeRef.current !== 'attract' && !state.over && !frozen
      const d = live ? dangerOf(state) : 0
      const k = d >= 0.6 ? clamp01((d - 0.6) / 0.4) : 0
      if (edge) {
        edge.style.opacity = String(k)
        edge.style.setProperty('--pulse', `${(0.9 - 0.45 * k).toFixed(2)}s`)
      }
      if (k > 0 || d >= 0.6) {
        if (now >= nextBeat) {
          sfx.heartbeat(k)
          nextBeat = now + (0.9 - 0.45 * k) * 1000
        }
      }
    }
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
      updateHud(game.state, dt)
      updateDanger(game.state, frozen, now)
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
      for (const el of pops) el.remove()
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

      // M mutes, but only on screens where nobody is typing words (M is a letter players type).
      const isMute = e.key === 'm' || e.key === 'M'
      const toggleMute = () => setMuted(sfx.toggleMute())

      if (arcadeRef.current) {
        if (e.key === 'Escape') exitArcade()
        else if (isMute) toggleMute()
        return
      }

      const v = versusRef.current
      if (e.key === 'Tab' && (v.phase === 'playing' || (v.phase === 'idle' && modeRef.current === 'solo' && !overRef.current))) {
        e.preventDefault()
        gameRef.current?.skipTarget(0)
        return
      }
      if (v.phase !== 'idle') {
        if (e.key === 'Escape') leaveVersus()
        else if (isMute && (v.phase === 'lobby' || v.phase === 'result')) toggleMute()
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
          startSolo()
        } else if (isMute) toggleMute()
        return
      }
      if (m === 'solo') {
        if (overRef.current) {
          if (e.key === 'Enter') {
            e.preventDefault()
            startSolo()
          } else if (isMute) toggleMute()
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
    <div
      ref={rootRef}
      className={`app mode-${mode}${arcade ? ' arcade' : ''}${(mode === 'solo' && over) || versus.phase === 'result' ? ' is-over' : ''}`}
    >
      <div ref={stageRef} className="stage" />
      <div ref={tagsRef} className="tags" />
      <div className="flash" />
      <div className="crt" />
      <div ref={dangerRef} className="danger-edge" />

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
              <span ref={streakRef}>000</span> <span ref={multRef} className="mult" data-tier="x1">x1</span>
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

        <div className="hud-br">
          <span className={`sfx-label${muted ? ' off' : ''}`}>{muted ? 'SFX OFF' : 'SFX ON'}</span>
          {isSupabaseConfigured && online > 0 && <span className="online">ONLINE {pad(online, 2)}</span>}
        </div>

        <div ref={toastRef} className="toast" />
      </div>

      {arcade && gameRef.current && <ArcadeHost game={gameRef.current} onExit={exitArcade} />}

      {mode === 'attract' && !arcade && versus.phase !== 'countdown' && (
        <>
          <div className="attract-title">
            <h1>QWERTY OF THE DEAD</h1>
            <p className="tagline">TYPE FAST. KEEP YOUR STREAK. SURVIVE THE ALLEY.</p>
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
            <button className="arcade-btn" onClick={blurAnd(startSolo)}>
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
            <p className="notice">VERSUS OFFLINE</p>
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
              <h2>YOU GOT EATEN</h2>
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
                {over.score > 0 && (
                  <ScoreEntry
                    key={over.id}
                    score={over.score}
                    wpm={over.wpm}
                    maxStreak={over.bestStreak}
                    mode="solo"
                    onSubmitted={bumpBoard}
                    onEscape={() => startMode('attract')}
                    onEmptyEnter={startSolo}
                  />
                )}
              </div>
              <div className="buttons">
                <button className="arcade-btn" onClick={blurAnd(startSolo)}>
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
              <h2>{versus.won ? 'RIVAL DEVOURED — YOU WIN' : 'YOU GOT EATEN'}</h2>
              <dl>
                <dt>YOU</dt>
                <dd>{pad(over.score, 6)}</dd>
                <dt>RIVAL</dt>
                <dd>{versus.rivalScore === null ? '------' : pad(versus.rivalScore, 6)}</dd>
                <dt>WPM</dt>
                <dd>{pad(over.wpm, 3)}</dd>
              </dl>
              <div className="over-entry">
                {over.score > 0 && (
                  <ScoreEntry
                    key={over.id}
                    score={over.score}
                    wpm={over.wpm}
                    maxStreak={over.bestStreak}
                    mode="versus"
                    onSubmitted={bumpBoard}
                    onEscape={leaveVersus}
                    onEmptyEnter={rematch}
                  />
                )}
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
