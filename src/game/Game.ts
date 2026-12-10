import {
  ALLEY_HALF_WIDTH,
  BITE_Z,
  MAX_HP,
  SPAWN_Z,
  type GameApi,
  type GameEvent,
  type GameMode,
  type GameState,
  type Zombie,
  type ZombieKind,
} from './types'
import { pickWord } from './words'

interface KindSpec {
  /** Base world units per second. */
  speed: number
  /** Bonus added on kill. */
  score: number
  /** Relative spawn weight once unlocked. */
  weight: number
  /** First wave this kind can spawn in. */
  minWave: number
}

const KIND: Record<ZombieKind, KindSpec> = {
  walker: { speed: 2.2, score: 100, weight: 65, minWave: 1 },
  sprinter: { speed: 4.2, score: 150, weight: 20, minWave: 2 },
  brute: { speed: 1.5, score: 300, weight: 15, minWave: 2 },
}
const KINDS = Object.keys(KIND) as ZombieKind[]

const MAX_DT = 0.1
const MAX_LIVE = 7
const KILLS_PER_WAVE = 8
const SPAWN_INTERVAL_START = 2.2
const SPAWN_INTERVAL_STEP = 0.15
const SPAWN_INTERVAL_FLOOR = 0.8
const SPEED_PER_WAVE = 0.05
const SPEED_SCALE_CAP = 1.6
const LURCH = 1.6
const SPAWN_GAP_X = 1.0
const SPAWN_ZONE_DEPTH = 6
const SPAWN_X_MARGIN = 0.3
const ATTRACT_RESET_DELAY = 2.5
const AI_MIN_CPS = 8
const AI_MAX_CPS = 11
const AI_TYPO_RATE = 0.03
/** The AI waits until a zombie has walked this far in before locking on, so the demo has some menace. */
const AI_ENGAGE_Z = -14
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'

function freshState(mode: GameMode): GameState {
  return {
    mode,
    zombies: [],
    targetId: null,
    score: 0,
    streak: 0,
    bestStreak: 0,
    kills: 0,
    hp: MAX_HP,
    wave: 1,
    time: 0,
    over: false,
  }
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

export class Game implements GameApi {
  readonly state: GameState
  private listeners = new Set<(e: GameEvent) => void>()
  private extraWords: string[] = []
  private nextId = 1
  private spawnTimer = 0
  private overTimer = 0
  private aiTimer = 0

  constructor(mode: GameMode = 'attract') {
    this.state = freshState(mode)
    this.reset(mode)
  }

  on(listener: (e: GameEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  reset(mode: GameMode): void {
    const zombies = this.state.zombies
    zombies.length = 0
    Object.assign(this.state, freshState(mode), { zombies })
    this.spawnTimer = SPAWN_INTERVAL_START - 0.6
    this.overTimer = 0
    this.aiTimer = 0.5
    if (mode === 'attract') this.seedAttract()
  }

  /** Demo opens mid-fight so the zero-click preview shows action from the first second. */
  private seedAttract(): void {
    const seeds: [ZombieKind, number][] = [
      ['walker', -9],
      ['sprinter', -16],
      ['walker', -22],
      ['brute', -28],
    ]
    for (const [kind, z] of seeds) {
      this.spawn(kind)
      this.state.zombies[this.state.zombies.length - 1].z = z
    }
  }

  update(dt: number): void {
    const s = this.state
    dt = Math.min(Math.max(dt, 0), MAX_DT)
    if (s.over) {
      if (s.mode !== 'attract') return
      this.overTimer += dt
      if (this.overTimer >= ATTRACT_RESET_DELAY) this.reset('attract')
      return
    }
    s.time += dt
    for (const z of s.zombies) z.z += z.speed * dt
    this.resolveBites()
    if (s.over) return
    this.tickSpawner(dt)
    if (s.mode === 'attract') this.tickAi(dt)
  }

  typeChar(ch: string): void {
    const s = this.state
    if (s.over || ch.length !== 1) return
    let target = this.target()
    if (!target) {
      target = this.nearestStartingWith(ch)
      if (!target) return this.typo()
      s.targetId = target.id
    }
    if (target.word[target.typed] !== ch) return this.typo()

    target.typed += 1
    s.streak += 1
    s.bestStreak = Math.max(s.bestStreak, s.streak)
    s.score += 10 * (1 + Math.floor(s.streak / 5))
    this.emit({ type: 'hit', zombie: target })
    if (s.streak % 5 === 0) this.emit({ type: 'streak', streak: s.streak })
    if (target.typed >= target.word.length) this.kill(target)
  }

  spawn(kind: ZombieKind): void {
    const s = this.state
    if (s.over) return
    const taken = new Set(s.zombies.map((z) => z.word))
    const zombie: Zombie = {
      id: this.nextId++,
      kind,
      word: pickWord(kind, taken, this.extraWords),
      typed: 0,
      x: this.spawnX(),
      z: SPAWN_Z,
      speed: KIND[kind].speed * Math.min(1 + (s.wave - 1) * SPEED_PER_WAVE, SPEED_SCALE_CAP),
    }
    s.zombies.push(zombie)
    this.emit({ type: 'spawn', zombie })
  }

  addWords(words: string[]): void {
    for (const raw of words) {
      const w = raw
        .toLowerCase()
        .replace(/[^a-z ]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (w.length >= 3 && w.length <= 40 && !this.extraWords.includes(w)) this.extraWords.push(w)
    }
  }

  // --- internals ---

  private emit(e: GameEvent): void {
    for (const l of this.listeners) l(e)
  }

  private target(): Zombie | undefined {
    const id = this.state.targetId
    return id === null ? undefined : this.state.zombies.find((z) => z.id === id)
  }

  private nearestStartingWith(ch: string): Zombie | undefined {
    let best: Zombie | undefined
    for (const z of this.state.zombies) {
      if (z.word[0] === ch && (!best || z.z > best.z)) best = z
    }
    return best
  }

  private remove(zombie: Zombie): void {
    const s = this.state
    s.zombies.splice(s.zombies.indexOf(zombie), 1)
    if (s.targetId === zombie.id) s.targetId = null
  }

  private kill(zombie: Zombie): void {
    const s = this.state
    s.score += KIND[zombie.kind].score
    s.kills += 1
    s.wave = 1 + Math.floor(s.kills / KILLS_PER_WAVE)
    this.remove(zombie)
    this.emit({ type: 'kill', zombie })
  }

  private typo(): void {
    this.state.streak = 0
    for (const z of this.state.zombies) z.z += LURCH
    this.emit({ type: 'typo' })
  }

  private resolveBites(): void {
    const s = this.state
    for (const z of s.zombies.filter((z) => z.z >= BITE_Z)) {
      this.remove(z)
      s.hp -= 1
      s.streak = 0
      this.emit({ type: 'bite', zombie: z })
      if (s.hp <= 0) {
        s.over = true
        this.emit({ type: 'gameover' })
        return
      }
    }
  }

  private tickSpawner(dt: number): void {
    const s = this.state
    this.spawnTimer += dt
    const interval = Math.max(
      SPAWN_INTERVAL_FLOOR,
      SPAWN_INTERVAL_START - (s.wave - 1) * SPAWN_INTERVAL_STEP,
    )
    if (this.spawnTimer < interval || s.zombies.length >= MAX_LIVE) return
    this.spawnTimer = 0
    this.spawn(this.rollKind())
  }

  private rollKind(): ZombieKind {
    const open = KINDS.filter((k) => KIND[k].minWave <= this.state.wave)
    let roll = Math.random() * open.reduce((sum, k) => sum + KIND[k].weight, 0)
    for (const k of open) {
      roll -= KIND[k].weight
      if (roll < 0) return k
    }
    return open[0]
  }

  private spawnX(): number {
    const limit = ALLEY_HALF_WIDTH - SPAWN_X_MARGIN
    const nearSpawn = this.state.zombies.filter((z) => z.z < SPAWN_Z + SPAWN_ZONE_DEPTH)
    let x = rand(-limit, limit)
    for (let i = 0; i < 12; i++) {
      if (nearSpawn.every((z) => Math.abs(z.x - x) >= SPAWN_GAP_X)) break
      x = rand(-limit, limit)
    }
    return x
  }

  /** Attract-mode typist: steady cadence, nearest zombie first, the odd deliberate typo. */
  private tickAi(dt: number): void {
    this.aiTimer -= dt
    while (this.aiTimer <= 0 && !this.state.over) {
      this.aiTimer += 1 / rand(AI_MIN_CPS, AI_MAX_CPS)
      const ch = this.aiNextChar()
      if (ch) this.typeChar(ch)
    }
  }

  private aiNextChar(): string | null {
    const s = this.state
    const target = this.target()
    const fumble = Math.random() < AI_TYPO_RATE
    if (target) {
      const want = target.word[target.typed]
      return fumble ? this.letterOtherThan([want]) : want
    }
    let nearest: Zombie | undefined
    for (const z of s.zombies) if (!nearest || z.z > nearest.z) nearest = z
    if (!nearest || nearest.z < AI_ENGAGE_Z) return null
    return fumble ? this.letterOtherThan(s.zombies.map((z) => z.word[0])) : nearest.word[0]
  }

  private letterOtherThan(avoid: string[]): string {
    const options = [...LETTERS].filter((c) => !avoid.includes(c))
    return options[Math.floor(Math.random() * options.length)]
  }
}

export function createGame(mode?: GameMode): GameApi {
  return new Game(mode)
}
