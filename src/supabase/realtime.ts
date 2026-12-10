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
