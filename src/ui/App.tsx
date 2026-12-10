import { useEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { createGame } from '../game/Game'
import { AlleyScene } from '../scene/AlleyScene'
import { MAX_HP } from '../game/types'
import type { GameApi, GameEvent, GameMode, GameState, SceneApi } from '../game/types'

interface OverStats {
  score: number
  kills: number
  bestStreak: number
}

interface TagEntry {
  el: HTMLDivElement
  typed: number
}

const pad = (n: number, len: number) => String(Math.floor(n)).padStart(len, '0')

export function App() {
  const [mode, setMode] = useState<GameMode>('attract')
  const [over, setOver] = useState<OverStats | null>(null)
  const [versusMsg, setVersusMsg] = useState(false)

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

  const gameRef = useRef<GameApi | null>(null)
  const modeRef = useRef<GameMode>('attract')
  const overRef = useRef(false)

  const startMode = (m: GameMode) => {
    gameRef.current?.reset(m)
    modeRef.current = m
    overRef.current = false
    setMode(m)
    setOver(null)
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
    const toast = (text: string) => {
      const el = toastRef.current
      if (!el) return
      el.textContent = text
      el.classList.remove('show')
      void el.offsetWidth
      el.classList.add('show')
      later(() => el.classList.remove('show'), 700)
    }

    let attractRestart = false
    const offScene = game.on((e) => scene.handleEvent(e))
    const offUi = game.on((e: GameEvent) => {
      if (e.type === 'typo') flash('fx-typo', 120)
      else if (e.type === 'bite') flash('fx-bite', 260)
      else if (e.type === 'streak') toast(`STREAK x${e.streak}`)
      else if (e.type === 'gameover') {
        if (game.state.mode === 'attract') {
          attractRestart = true
        } else {
          overRef.current = true
          const s = game.state
          setOver({ score: s.score, kills: s.kills, bestStreak: s.bestStreak })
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
      game.update(dt)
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
      scene.dispose()
      canvas.remove()
      for (const entry of tags.values()) entry.el.remove()
      tags.clear()
      root.classList.remove('fx-typo', 'fx-bite')
      gameRef.current = null
    }
  }, [])

  // Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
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
        const k = e.key.toLowerCase()
        if (k === ' ' || (k.length === 1 && k >= 'a' && k <= 'z')) {
          if (k === ' ') e.preventDefault()
          gameRef.current?.typeChar(k)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Versus link-down notice.
  useEffect(() => {
    if (!versusMsg) return
    const t = window.setTimeout(() => setVersusMsg(false), 2000)
    return () => clearTimeout(t)
  }, [versusMsg])

  const blurAnd = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur()
    fn()
  }

  return (
    <div ref={rootRef} className={`app mode-${mode}`}>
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
              <div className="rival-fill" />
            </div>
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

        <div ref={toastRef} className="toast" />
      </div>

      {mode === 'attract' && (
        <>
          <div className="attract-title">
            <h1>SEGFAULT ALLEY</h1>
            <p className="tagline">TYPE OR BE DEPRECATED</p>
          </div>
          <div className="attract-menu">
            <div className="buttons">
              <button className="arcade-btn" onClick={blurAnd(() => startMode('solo'))}>
                [ SOLO HORDE ]
              </button>
              <button className="arcade-btn" onClick={blurAnd(() => setVersusMsg(true))}>
                [ 1V1 VERSUS ]
              </button>
            </div>
            {versusMsg ? (
              <p className="notice">VERSUS LINK DOWN — COMING ONLINE</p>
            ) : (
              <p className="press blink">PRESS ENTER</p>
            )}
          </div>
          <div className="demo-label">DEMO PLAY</div>
        </>
      )}

      {mode === 'solo' && over && (
        <div className="gameover">
          <h2>CONNECTION TERMINATED</h2>
          <dl>
            <dt>SCORE</dt>
            <dd>{pad(over.score, 6)}</dd>
            <dt>KILLS</dt>
            <dd>{pad(over.kills, 3)}</dd>
            <dt>BEST STREAK</dt>
            <dd>{pad(over.bestStreak, 3)}</dd>
          </dl>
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
      )}
    </div>
  )
}
