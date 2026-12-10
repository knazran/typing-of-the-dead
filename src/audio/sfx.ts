// Synthesised arcade SFX. Web Audio only, no asset files.
// The AudioContext is created lazily on the first call (which will be inside
// a keypress handler), so autoplay policies never block it.

import type { ZombieKind } from '../game/types'

let ctx: AudioContext | null = null
let master: GainNode | null = null
let noiseBuffer: AudioBuffer | null = null
let muted = false

function audio(): { ac: AudioContext; out: GainNode } | null {
  if (typeof window === 'undefined' || muted) return null
  if (!ctx) {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    try {
      ctx = new Ctor()
    } catch {
      return null
    }
    master = ctx.createGain()
    master.gain.value = 0.5
    master.connect(ctx.destination)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return master ? { ac: ctx, out: master } : null
}

interface ToneOpts {
  type: OscillatorType
  freq: number
  /** glide target frequency by the end of the note */
  freqEnd?: number
  dur: number
  gain: number
  /** start offset in seconds from now */
  at?: number
}

function tone(o: ToneOpts): void {
  const a = audio()
  if (!a) return
  const t0 = a.ac.currentTime + (o.at ?? 0)
  const osc = a.ac.createOscillator()
  const g = a.ac.createGain()
  osc.type = o.type
  osc.frequency.setValueAtTime(o.freq, t0)
  if (o.freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.freqEnd), t0 + o.dur)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(o.gain, t0 + 0.004)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur)
  osc.connect(g).connect(a.out)
  osc.start(t0)
  osc.stop(t0 + o.dur + 0.02)
}

interface NoiseOpts {
  dur: number
  gain: number
  filter: BiquadFilterType
  freq: number
  freqEnd?: number
  at?: number
}

function noise(o: NoiseOpts): void {
  const a = audio()
  if (!a) return
  if (!noiseBuffer) {
    noiseBuffer = a.ac.createBuffer(1, a.ac.sampleRate, a.ac.sampleRate)
    const data = noiseBuffer.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  }
  const t0 = a.ac.currentTime + (o.at ?? 0)
  const src = a.ac.createBufferSource()
  src.buffer = noiseBuffer
  const f = a.ac.createBiquadFilter()
  f.type = o.filter
  f.frequency.setValueAtTime(o.freq, t0)
  if (o.freqEnd) f.frequency.exponentialRampToValueAtTime(Math.max(1, o.freqEnd), t0 + o.dur)
  const g = a.ac.createGain()
  g.gain.setValueAtTime(o.gain, t0)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur)
  src.connect(f).connect(g).connect(a.out)
  src.start(t0, Math.random() * 0.5)
  src.stop(t0 + o.dur + 0.02)
}

export const sfx = {
  isMuted(): boolean {
    return muted
  },

  /** Flip mute. Muted calls return before touching the AudioContext. Returns the new muted state. */
  toggleMute(): boolean {
    muted = !muted
    return muted
  },

  /** Wet low thud plus a short downward growl: a zombie got its teeth in. */
  bite(): void {
    tone({ type: 'sine', freq: 110, freqEnd: 38, dur: 0.28, gain: 0.85 })
    noise({ dur: 0.18, gain: 0.55, filter: 'lowpass', freq: 700, freqEnd: 120 })
    tone({ type: 'sawtooth', freq: 190, freqEnd: 70, dur: 0.32, gain: 0.18, at: 0.04 })
    tone({ type: 'square', freq: 196, freqEnd: 74, dur: 0.32, gain: 0.08, at: 0.05 })
  },

  /** Short rising arpeggio; more notes at higher streaks (2 at x5, capped at 5). */
  streak(n: number): void {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5]
    const count = Math.min(notes.length, 1 + Math.floor(Math.max(n, 5) / 5))
    for (let i = 0; i < count; i++) {
      tone({ type: 'square', freq: notes[i], dur: 0.07, gain: 0.12, at: i * 0.055 })
    }
  },

  /** Tiny high blip when a new zombie is locked. */
  lock(): void {
    tone({ type: 'square', freq: 1760, freqEnd: 2093, dur: 0.035, gain: 0.07 })
  },

  /** Low lub-dub thump; intensity 0..1 scales loudness. */
  heartbeat(intensity: number): void {
    const g = 0.45 + 0.4 * Math.min(Math.max(intensity, 0), 1)
    tone({ type: 'sine', freq: 60, freqEnd: 42, dur: 0.14, gain: g })
    tone({ type: 'sine', freq: 52, freqEnd: 38, dur: 0.16, gain: g * 0.8, at: 0.17 })
  },

  /** Two-note coin-insert chirp. */
  start(): void {
    tone({ type: 'square', freq: 987.77, dur: 0.08, gain: 0.16 })
    tone({ type: 'square', freq: 1318.5, dur: 0.32, gain: 0.16, at: 0.08 })
  },

  /** Crisp mechanical click; pitch climbs with the streak (capped). */
  keyClick(streak: number): void {
    const step = Math.min(Math.max(streak, 0), 24)
    const pitch = Math.pow(2, step / 24) // up to one octave
    noise({ dur: 0.025, gain: 0.35, filter: 'highpass', freq: 2500 * pitch })
    tone({ type: 'square', freq: 880 * pitch, freqEnd: 660 * pitch, dur: 0.045, gain: 0.12 })
  },

  /** Harsh jammed-gun buzzer thud. */
  typo(): void {
    tone({ type: 'sawtooth', freq: 130, freqEnd: 70, dur: 0.2, gain: 0.3 })
    tone({ type: 'square', freq: 138, freqEnd: 74, dur: 0.2, gain: 0.2 })
    noise({ dur: 0.08, gain: 0.3, filter: 'lowpass', freq: 500 })
  },

  /** Punchy pop / explosion; brutes get a long sub-bass boom. */
  zombieKill(kind: ZombieKind): void {
    if (kind === 'brute') {
      tone({ type: 'sine', freq: 140, freqEnd: 32, dur: 0.6, gain: 0.9 })
      tone({ type: 'square', freq: 90, freqEnd: 40, dur: 0.3, gain: 0.25 })
      noise({ dur: 0.55, gain: 0.7, filter: 'lowpass', freq: 2200, freqEnd: 120 })
      tone({ type: 'square', freq: 523, freqEnd: 1046, dur: 0.12, gain: 0.12, at: 0.08 })
    } else if (kind === 'sprinter') {
      tone({ type: 'square', freq: 900, freqEnd: 220, dur: 0.12, gain: 0.25 })
      noise({ dur: 0.12, gain: 0.45, filter: 'bandpass', freq: 3200, freqEnd: 800 })
      tone({ type: 'square', freq: 1320, dur: 0.06, gain: 0.12, at: 0.06 })
    } else {
      tone({ type: 'sine', freq: 260, freqEnd: 60, dur: 0.22, gain: 0.6 })
      noise({ dur: 0.2, gain: 0.5, filter: 'lowpass', freq: 3000, freqEnd: 300 })
      tone({ type: 'square', freq: 784, dur: 0.06, gain: 0.1, at: 0.05 })
    }
  },

  /** Urgent two-tone alert, repeated: a rival sent reinforcements. */
  attackWarning(): void {
    for (let i = 0; i < 3; i++) {
      tone({ type: 'square', freq: 988, dur: 0.09, gain: 0.22, at: i * 0.22 })
      tone({ type: 'square', freq: 740, dur: 0.09, gain: 0.22, at: i * 0.22 + 0.11 })
    }
  },

  /** Descending minor chord that sags and dies. */
  gameOver(): void {
    const chords = [
      [440, 523.25, 659.25], // A minor
      [392, 466.16, 587.33], // G minor
      [329.63, 392, 493.88], // E minor
      [220, 261.63, 311.13], // A diminished, low
    ]
    chords.forEach((chord, i) => {
      const last = i === chords.length - 1
      for (const f of chord) {
        tone({
          type: 'sawtooth',
          freq: f,
          freqEnd: last ? f * 0.5 : f * 0.97,
          dur: last ? 1.4 : 0.36,
          gain: 0.12,
          at: i * 0.34,
        })
      }
    })
    noise({ dur: 1.2, gain: 0.15, filter: 'lowpass', freq: 900, freqEnd: 60, at: 1.02 })
  },
}
