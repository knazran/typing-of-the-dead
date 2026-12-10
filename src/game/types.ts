// Shared contract between game/ (logic), scene/ (Three.js) and ui/ (React HUD).
// Owned by the orchestrator. Workers code against it and do not edit it.
//
// World space: camera sits at (0, 1.6, 0) looking down -Z.
// Zombies spawn at z = SPAWN_Z and walk toward +Z. Reaching BITE_Z bites the player.
// x is the lateral lane position inside the alley, within [-ALLEY_HALF_WIDTH, ALLEY_HALF_WIDTH].

export const SPAWN_Z = -38
export const BITE_Z = -1.2
export const ALLEY_HALF_WIDTH = 2.6
export const MAX_HP = 5

/** 'arcade' = Arcade TV Mode: this screen is the host, 1-2 phones type. */
export type GameMode = 'attract' | 'solo' | 'versus' | 'arcade'
/** 0 = P1 (keyboard, or first phone). 1 = P2 (second phone, arcade mode only). */
export type PlayerIndex = 0 | 1
export type ZombieKind = 'walker' | 'sprinter' | 'brute'

export interface Zombie {
  id: number
  kind: ZombieKind
  /** Lowercase a-z and spaces only. Spaces must be typed. */
  word: string
  /** Count of correctly typed characters, 0..word.length. */
  typed: number
  x: number
  z: number
  /** World units per second toward +Z. */
  speed: number
}

/** Per-player numbers for the second player. P1's live at the top level of GameState. */
export interface PlayerState {
  targetId: number | null
  score: number
  streak: number
  bestStreak: number
  kills: number
}

export interface GameState {
  mode: GameMode
  /** Live zombies only. Killed zombies are removed in the same tick the kill event fires. */
  zombies: Zombie[]
  /** Id of the zombie the player is locked onto, or null. */
  targetId: number | null
  score: number
  streak: number
  bestStreak: number
  kills: number
  /**
   * Second player sharing this alley, or null. targetId/score/streak/bestStreak/kills above are P1's.
   * hp, wave and zombies are shared. Two players never lock the same zombie.
   */
  p2: PlayerState | null
  hp: number
  wave: number
  /** Seconds since the run started. */
  time: number
  over: boolean
}

export type GameEvent =
  | { type: 'spawn'; zombie: Zombie }
  /** A correct keystroke landed on this zombie. */
  | { type: 'hit'; zombie: Zombie; player: PlayerIndex }
  /** Word completed. Zombie carries its final x/z for the shatter effect. */
  | { type: 'kill'; zombie: Zombie; player: PlayerIndex }
  /** Wrong key. Streak already reset and all zombies already lurched forward. */
  | { type: 'typo'; player: PlayerIndex }
  /** Zombie reached the player and was removed. hp already decremented. */
  | { type: 'bite'; zombie: Zombie }
  /** Streak crossed a multiple of 5. Phase 2 turns this into a versus attack. */
  | { type: 'streak'; streak: number; player: PlayerIndex }
  /** Arcade mode only: the engine auto-locked this player onto the closest unclaimed zombie. */
  | { type: 'lock'; zombie: Zombie; player: PlayerIndex }
  | { type: 'gameover' }

export interface GameApi {
  readonly state: GameState
  /** Advance simulation. dt in seconds. Spawns, moves, bites. In attract mode also drives the AI typist. */
  update(dt: number): void
  /** Feed one typed character (lowercase a-z or space). Ignored when over. */
  typeChar(ch: string, player?: PlayerIndex): void
  /** Force-spawn a zombie now (Phase 2 versus attacks). */
  spawn(kind: ZombieKind): void
  /** Add phrases to the live word pool (Phase 2 community curses). */
  addWords(words: string[]): void
  /** Wipe state and start a fresh run in the given mode. players = 2 creates state.p2. */
  reset(mode: GameMode, players?: 1 | 2): void
  /** Add P2 to a run already in progress. No-op when p2 exists. */
  joinP2(): void
  /**
   * Target bailout. Drops the player's lock and resets that zombie's typed progress to 0.
   * In arcade mode, immediately re-locks onto the closest unclaimed zombie other than the dropped one
   * (emitting 'lock'); if there is none, autoLock picks one up next frame.
   */
  skipTarget(player?: PlayerIndex): void
  /** Subscribe to events. Returns an unsubscribe function. */
  on(listener: (e: GameEvent) => void): () => void
}

/** Screen-space anchor for a zombie's HTML word tag, in CSS pixels relative to the canvas. */
export interface TagAnchor {
  x: number
  y: number
  /** False when behind the camera or off screen. */
  visible: boolean
  /** 0 (far) .. 1 (at the player). Drives tag size and urgency colour. */
  proximity: number
}

export interface SceneApi {
  /** Match meshes to state.zombies (create, move, remove) and advance animation by dt seconds. */
  sync(state: GameState, dt: number): void
  /** React to game events (Phase 3 juice: shatter, jolt). Safe to call with any event. */
  handleEvent(e: GameEvent): void
  render(): void
  /** Call after sync(). Anchor sits just above the zombie's head. */
  project(zombie: Zombie): TagAnchor
  resize(width: number, height: number): void
  dispose(): void
}
