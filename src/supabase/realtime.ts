import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './client'
import type { ZombieKind } from '../game/types'

// Unambiguous letters only: no O / I (and no digits, so no 0 / 1 either).
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'

export function generateRoomCode(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('')
}

/** Uppercase and strip junk so "ab cd" typed by a player still joins room ABCD. */
export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4)
}

const noop = () => {}

/** Live player count on the shared lobby channel. Returns a cleanup function. */
export function subscribeGlobalPresence(
  playerId: string,
  onOnlineCount: (count: number) => void,
): () => void {
  if (!supabase) return noop
  const client = supabase
  const channel = client.channel('global-alley-presence', {
    config: { presence: { key: playerId } },
  })
  channel
    .on('presence', { event: 'sync' }, () => {
      onOnlineCount(Object.keys(channel.presenceState()).length)
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void channel.track({ online_at: Date.now() })
    })
  return () => {
    void client.removeChannel(channel)
  }
}

// ---------------------------------------------------------------------------
// Versus rooms (presence for connection state, broadcast for gameplay)
// ---------------------------------------------------------------------------

export interface OpponentProgress {
  score: number
  hp: number
  streak: number
  wpm: number
  /** 0 (clear) .. 1 (about to be bitten): proximity of the nearest zombie. Drives the rival danger meter. */
  danger: number
}

export interface VersusAttack {
  kind: ZombieKind
  count: number
}

export interface VersusCallbacks {
  /** Fires whenever the opponent joins or leaves the room. */
  onOpponentState: (connected: boolean, opponentId?: string) => void
  /** Opponent's live HUD numbers, sent a few times per second. */
  onOpponentProgress?: (progress: OpponentProgress) => void
  /** Opponent hit a streak: spawn `count` zombies of `kind` on this player's side. */
  onAttack?: (attack: VersusAttack) => void
  /** Both players are present and the host pressed start. */
  onStart?: () => void
  /** Opponent died. Their final score is included. */
  onOpponentGameOver?: (finalScore: number) => void
}

export interface VersusRoom {
  roomCode: string
  sendProgress(progress: OpponentProgress): void
  sendAttack(kind: ZombieKind, count?: number): void
  sendStart(): void
  sendGameOver(finalScore: number): void
  leave(): void
}

export function joinVersusRoom(
  roomCode: string,
  playerId: string,
  callbacks: VersusCallbacks,
): VersusRoom {
  const code = normalizeRoomCode(roomCode)
  if (!supabase) {
    return {
      roomCode: code,
      sendProgress: noop,
      sendAttack: noop,
      sendStart: noop,
      sendGameOver: noop,
      leave: noop,
    }
  }
  const client = supabase
  const channel: RealtimeChannel = client.channel(`versus-room-${code}`, {
    config: { presence: { key: playerId }, broadcast: { self: false } },
  })

  let lastOpponentId: string | undefined
  const syncOpponent = () => {
    const opponentId = Object.keys(channel.presenceState()).find((id) => id !== playerId)
    if (opponentId === lastOpponentId) return
    lastOpponentId = opponentId
    callbacks.onOpponentState(Boolean(opponentId), opponentId)
  }

  channel
    .on('presence', { event: 'sync' }, syncOpponent)
    .on('broadcast', { event: 'progress' }, ({ payload }) => {
      callbacks.onOpponentProgress?.(payload as OpponentProgress)
    })
    .on('broadcast', { event: 'attack' }, ({ payload }) => {
      callbacks.onAttack?.(payload as VersusAttack)
    })
    .on('broadcast', { event: 'start' }, () => callbacks.onStart?.())
    .on('broadcast', { event: 'gameover' }, ({ payload }) => {
      callbacks.onOpponentGameOver?.((payload as { finalScore: number }).finalScore)
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void channel.track({ joined_at: Date.now() })
    })

  const send = (event: string, payload: object) => {
    void channel.send({ type: 'broadcast', event, payload })
  }

  return {
    roomCode: code,
    sendProgress: (progress) => send('progress', progress),
    sendAttack: (kind, count = 1) => send('attack', { kind, count }),
    sendStart: () => send('start', {}),
    sendGameOver: (finalScore) => send('gameover', { finalScore }),
    leave: () => {
      void client.removeChannel(channel)
    },
  }
}

// ---------------------------------------------------------------------------
// Arcade TV mode: this screen hosts, phones are typing controllers.
// Broadcast only. Keystrokes never touch Postgres.
// ---------------------------------------------------------------------------

export type ArcadeSlot = 'P1' | 'P2' | 'SPECTATOR'
export type ArcadeHapticKind = 'kill' | 'typo' | 'attack' | 'bite'
export type ArcadeLinkStatus = 'connecting' | 'linked' | 'lost'

/** Phone → desktop. */
export interface CtrlJoin {
  playerId: string
  name: string
}
export interface CtrlChar {
  playerId: string
  /** One uppercase ASCII character. */
  char: string
}
export interface CtrlStart {
  playerId: string
}
export interface CtrlSkip {
  playerId: string
}

/** Desktop → phone. */
export interface HostAssign {
  playerId: string
  slot: ArcadeSlot
  color: string
}
export interface HostSync {
  playerId: string
  lockedWord: string | null
  typedLen: number
  streak: number
  score: number
  alive: boolean
}
export interface HostHaptic {
  playerId: string
  kind: ArcadeHapticKind
}

export interface ArcadeHostHandlers {
  onJoin: (msg: CtrlJoin) => void
  onChar: (msg: CtrlChar) => void
  onStart: (msg: CtrlStart) => void
  onSkip: (msg: CtrlSkip) => void
  /** Phone client ids currently present on the channel (host excluded). */
  onPresence?: (phoneIds: string[]) => void
}

export interface ArcadeHostLink {
  sendAssign: (msg: HostAssign) => void
  sendSync: (msg: HostSync) => void
  sendHaptic: (msg: HostHaptic) => void
  leave: () => void
}

export interface ArcadeControllerHandlers {
  onAssign: (msg: HostAssign) => void
  onSync: (msg: HostSync) => void
  onHaptic: (msg: HostHaptic) => void
  onStatus: (status: ArcadeLinkStatus) => void
}

export interface ArcadeControllerLink {
  sendJoin: () => void
  sendChar: (char: string) => void
  sendStart: () => void
  sendSkip: () => void
  leave: () => void
}

const CTRL_JOIN_RETRY_MS = 2000

function arcadeChannel(roomCode: string, clientId: string): RealtimeChannel | null {
  if (!supabase) return null
  return supabase.channel(`arcade-ctrl:${roomCode.toUpperCase()}`, {
    config: { broadcast: { self: false }, presence: { key: clientId } },
  })
}

export function joinArcadeAsHost(
  roomCode: string,
  hostId: string,
  handlers: ArcadeHostHandlers,
): ArcadeHostLink {
  const channel = arcadeChannel(roomCode, hostId)
  if (!channel || !supabase) {
    return { sendAssign: noop, sendSync: noop, sendHaptic: noop, leave: noop }
  }
  const client = supabase
  channel
    .on('broadcast', { event: 'ctrl_join' }, ({ payload }) => handlers.onJoin(payload as CtrlJoin))
    .on('broadcast', { event: 'ctrl_char' }, ({ payload }) => handlers.onChar(payload as CtrlChar))
    .on('broadcast', { event: 'ctrl_start' }, ({ payload }) => handlers.onStart(payload as CtrlStart))
    .on('broadcast', { event: 'ctrl_skip' }, ({ payload }) => handlers.onSkip(payload as CtrlSkip))
    .on('presence', { event: 'sync' }, () => {
      handlers.onPresence?.(Object.keys(channel.presenceState()).filter((id) => id !== hostId))
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void channel.track({ role: 'host' })
    })
  const send = (event: string, payload: object) => {
    void channel.send({ type: 'broadcast', event, payload })
  }
  return {
    sendAssign: (msg) => send('host_assign', msg),
    sendSync: (msg) => send('host_sync', msg),
    sendHaptic: (msg) => send('host_haptic', msg),
    leave: () => {
      void client.removeChannel(channel)
    },
  }
}

export function joinArcadeAsController(
  roomCode: string,
  playerId: string,
  handlers: ArcadeControllerHandlers,
): ArcadeControllerLink {
  const channel = arcadeChannel(roomCode, playerId)
  if (!channel || !supabase) {
    return { sendJoin: noop, sendChar: noop, sendStart: noop, sendSkip: noop, leave: noop }
  }
  const client = supabase
  let left = false
  let retry: ReturnType<typeof setInterval> | undefined
  const stopRetry = () => {
    clearInterval(retry)
    retry = undefined
  }
  const send = (event: string, payload: object) => {
    void channel.send({ type: 'broadcast', event, payload })
  }
  const sendJoin = () => send('ctrl_join', { playerId, name: 'PHONE' } satisfies CtrlJoin)

  handlers.onStatus('connecting')
  channel
    .on('broadcast', { event: 'host_assign' }, ({ payload }) => {
      const msg = payload as HostAssign
      if (msg.playerId !== playerId) return
      stopRetry()
      handlers.onAssign(msg)
    })
    .on('broadcast', { event: 'host_sync' }, ({ payload }) => {
      const msg = payload as HostSync
      if (msg.playerId === playerId) handlers.onSync(msg)
    })
    .on('broadcast', { event: 'host_haptic' }, ({ payload }) => {
      const msg = payload as HostHaptic
      if (msg.playerId === playerId) handlers.onHaptic(msg)
    })
    .subscribe((status) => {
      if (left) return
      if (status === 'SUBSCRIBED') {
        handlers.onStatus('linked')
        void channel.track({ role: 'controller' })
        // The host may subscribe after us: keep knocking until it seats us.
        sendJoin()
        stopRetry()
        retry = setInterval(sendJoin, CTRL_JOIN_RETRY_MS)
      } else {
        stopRetry()
        handlers.onStatus('lost')
      }
    })

  return {
    sendJoin,
    sendChar: (char) => send('ctrl_char', { playerId, char } satisfies CtrlChar),
    sendStart: () => send('ctrl_start', { playerId } satisfies CtrlStart),
    sendSkip: () => send('ctrl_skip', { playerId } satisfies CtrlSkip),
    leave: () => {
      left = true
      stopRetry()
      void client.removeChannel(channel)
    },
  }
}
