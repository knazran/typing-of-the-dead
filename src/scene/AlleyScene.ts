import * as THREE from 'three'
import { BITE_Z, SPAWN_Z } from '../game/types'
import type { GameEvent, GameMode, GameState, PlayerIndex, SceneApi, TagAnchor, Zombie } from '../game/types'
import { buildAlley, FOG_COLOR } from './alley'
import type { Alley } from './alley'
import { animateZombie, createZombie, KIND_MATS, KINDS, LUNGE_TIME, RECOIL_TIME } from './zombieMesh'
import type { ZombieRig } from './zombieMesh'

const CAM_POS = new THREE.Vector3(0, 1.6, 0)
const CAM_LOOK = new THREE.Vector3(0, 1.2, -10)

const RING_COLOR = 0xffe02a
const RING_P1_ARCADE = 0x5dff4f
const RING_P2_ARCADE = 0x35e0ff

const PARTICLE_COUNT = 64
const PARTICLE_LIFE = 0.9
const GRAVITY = 11
const BURST: Record<Zombie['kind'], number> = { walker: 18, sprinter: 16, brute: 26 }

const TRACER_COUNT = 4
const TRACER_LIFE = 0.06
const MUZZLE_LIFE = 0.05
const TRACER_YELLOW = 0xffe02a
const RING_FLASH_LIFE = 0.08

const FOG_TYPO = new THREE.Color(0x3a0606)
const FOG_BITE = new THREE.Color(0x6a0808)

type Slot = 'skin' | 'torso' | 'legs' | 'gore'
/** Body-space spawn points for shatter cubes (base 1.7-tall body, before kind scale). */
const SHATTER_SLOTS: { x: number; y: number; z: number; mat: Slot }[] = [
  { x: 0, y: 1.55, z: 0, mat: 'skin' },
  { x: -0.15, y: 1.1, z: 0, mat: 'torso' },
  { x: 0.15, y: 1.1, z: 0, mat: 'torso' },
  { x: -0.33, y: 1.33, z: 0.35, mat: 'skin' },
  { x: 0.33, y: 1.33, z: 0.35, mat: 'skin' },
  { x: -0.1, y: 0.4, z: 0, mat: 'legs' },
  { x: 0.1, y: 0.4, z: 0, mat: 'legs' },
  { x: 0, y: 1.0, z: 0.1, mat: 'torso' },
  { x: 0, y: 1.25, z: 0.12, mat: 'gore' },
]

interface Particle {
  mesh: THREE.Mesh
  vel: THREE.Vector3
  spin: THREE.Vector3
  size: number
  life: number
  age: number
  bounced: boolean
}

interface Tracer {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>
  age: number
}

const unitBox = new THREE.BoxGeometry(1, 1, 1)
const goreMat = new THREE.MeshLambertMaterial({ color: 0x6a1010, flatShading: true })

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

export class AlleyScene implements SceneApi {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(62, 1, 0.1, 100)
  private alley: Alley
  private rigs = new Map<number, ZombieRig>()
  private ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  private ring2: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  private particles: Particle[] = []
  private nextParticle = 0
  private tracers: Tracer[] = []
  private nextTracer = 0
  private muzzle: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  private muzzleAge = MUZZLE_LIFE
  private shotSide = 1
  private mode: GameMode = 'attract'
  private ringFlash: [number, number] = [0, 0]
  private fog: THREE.FogExp2
  private bg: THREE.Color
  private fogBase = new THREE.Color(FOG_COLOR)
  private fogTint = FOG_TYPO
  private fogFlash = 0
  private fogFlashLife = 1
  private white = new THREE.Color(0xffffff)
  private time = 0
  private shake = 0
  private width = 1
  private height = 1
  private tmp = new THREE.Vector3()
  private look = new THREE.Vector3()

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'low-power' })
    this.renderer.setPixelRatio(1)
    this.renderer.setClearColor(FOG_COLOR)

    this.alley = buildAlley(this.scene)

    // Lock-on cue: flat yellow square ring on the ground, shared by whichever zombie is targeted.
    const ringGeo = new THREE.RingGeometry(0.5, 0.64, 4, 1, Math.PI / 4)
    const makeRing = (color: number) => {
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, fog: false }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.visible = false
      this.scene.add(ring)
      return ring
    }
    this.ring = makeRing(RING_COLOR)
    // Second player's lock-on (arcade mode only).
    this.ring2 = makeRing(RING_P2_ARCADE)

    this.fog = this.scene.fog as THREE.FogExp2
    this.bg = this.scene.background as THREE.Color

    // Shatter cubes: unit boxes scaled per burst, material swapped to the zombie's palette.
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const mesh = new THREE.Mesh(unitBox, goreMat)
      mesh.visible = false
      this.scene.add(mesh)
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        spin: new THREE.Vector3(),
        size: 0.1,
        life: PARTICLE_LIFE,
        age: PARTICLE_LIFE,
        bounced: false,
      })
    }

    // Shot tracers: unit boxes stretched along their local Z between gun and target.
    for (let i = 0; i < TRACER_COUNT; i++) {
      const mesh = new THREE.Mesh(
        unitBox,
        new THREE.MeshBasicMaterial({ color: TRACER_YELLOW, fog: false, transparent: true, depthWrite: false }),
      )
      mesh.visible = false
      this.scene.add(mesh)
      this.tracers.push({ mesh, age: TRACER_LIFE })
    }

    // Muzzle flash: one additive quad low in front of the camera, facing +Z.
    this.muzzle = new THREE.Mesh(
      new THREE.PlaneGeometry(0.07, 0.07),
      new THREE.MeshBasicMaterial({
        color: 0xfff2b0,
        fog: false,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    this.muzzle.visible = false
    this.scene.add(this.muzzle)

    this.camera.position.copy(CAM_POS)
    this.camera.lookAt(CAM_LOOK)
    this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight)
  }

  sync(state: GameState, dt: number): void {
    this.time += dt
    this.mode = state.mode
    const t = this.time

    // Create / move / remove zombie meshes.
    const live = new Set<number>()
    for (const z of state.zombies) {
      live.add(z.id)
      let rig = this.rigs.get(z.id)
      if (!rig) {
        rig = createZombie(z.kind)
        this.rigs.set(z.id, rig)
        this.scene.add(rig.root)
      }
      animateZombie(rig, z, t, dt)
    }
    for (const [id, rig] of this.rigs) {
      if (!live.has(id)) {
        this.scene.remove(rig.root)
        this.rigs.delete(id)
      }
    }

    // Lock-on rings.
    this.ringFlash[0] = Math.max(0, this.ringFlash[0] - dt)
    this.ringFlash[1] = Math.max(0, this.ringFlash[1] - dt)
    this.placeRing(this.ring, state, state.targetId, t, state.mode === 'arcade' ? RING_P1_ARCADE : RING_COLOR, this.ringFlash[0])
    this.placeRing(this.ring2, state, state.p2?.targetId ?? null, t, RING_P2_ARCADE, this.ringFlash[1])

    this.updateParticles(dt)

    // Tracers and muzzle flash fade out fast.
    for (const tr of this.tracers) {
      if (tr.age >= TRACER_LIFE) continue
      tr.age += dt
      tr.mesh.visible = tr.age < TRACER_LIFE
      tr.mesh.material.opacity = 1 - tr.age / TRACER_LIFE
    }
    if (this.muzzleAge < MUZZLE_LIFE) {
      this.muzzleAge += dt
      this.muzzle.visible = this.muzzleAge < MUZZLE_LIFE
      this.muzzle.material.opacity = 1 - this.muzzleAge / MUZZLE_LIFE
    }

    // Fog / sky flash toward red, then back.
    if (this.fogFlash > 0) {
      this.fogFlash = Math.max(0, this.fogFlash - dt)
      const k = this.fogFlash / this.fogFlashLife
      this.fog.color.copy(this.fogBase).lerp(this.fogTint, k)
      this.bg.copy(this.fog.color)
    }

    // Camera: breathing sway plus decaying jolt.
    this.shake *= Math.exp(-dt * 9)
    const sh = this.shake
    this.camera.position.set(
      CAM_POS.x + Math.sin(t * 0.9) * 0.04 + (Math.random() - 0.5) * sh,
      CAM_POS.y + Math.sin(t * 1.7) * 0.025 + (Math.random() - 0.5) * sh,
      CAM_POS.z,
    )
    this.look.set(CAM_LOOK.x + Math.sin(t * 0.45) * 0.25, CAM_LOOK.y + Math.sin(t * 0.8) * 0.06, CAM_LOOK.z)
    this.camera.lookAt(this.look)
    this.camera.updateMatrixWorld()

    this.alley.update(t)
  }

  private placeRing(
    ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>,
    state: GameState,
    targetId: number | null,
    t: number,
    color: number,
    flash: number,
  ): void {
    const target = targetId === null ? undefined : state.zombies.find((z) => z.id === targetId)
    ring.visible = Boolean(target)
    if (!target) return
    const f = flash / RING_FLASH_LIFE
    const s = KINDS[target.kind].scale * (1 + Math.sin(t * 9) * 0.12 + f * 0.3)
    ring.material.color.setHex(color).lerp(this.white, f * 0.8)
    ring.position.set(target.x, 0.03, target.z)
    ring.scale.set(s, s, s)
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      if (p.age >= p.life) continue
      p.age += dt
      if (p.age >= p.life) {
        p.mesh.visible = false
        continue
      }
      p.vel.y -= GRAVITY * dt
      p.mesh.position.addScaledVector(p.vel, dt)
      const floor = p.size * 0.5
      if (p.mesh.position.y < floor) {
        p.mesh.position.y = floor
        if (!p.bounced && p.vel.y < 0) {
          // One bounce, then it slides to rest.
          p.bounced = true
          p.vel.set(p.vel.x * 0.6, -p.vel.y * 0.4, p.vel.z * 0.6)
        } else {
          p.vel.set(p.vel.x * 0.9, 0, p.vel.z * 0.9)
        }
      }
      p.mesh.rotation.x += p.spin.x * dt
      p.mesh.rotation.y += p.spin.y * dt
      p.mesh.rotation.z += p.spin.z * dt
      const a = p.age / p.life
      p.mesh.scale.setScalar(p.size * (1 - a * a))
    }
  }

  handleEvent(e: GameEvent): void {
    switch (e.type) {
      case 'hit': {
        const rig = this.rigs.get(e.zombie.id)
        if (rig) {
          rig.flash = 0.09
          rig.recoil = RECOIL_TIME
        }
        this.ringFlash[e.player] = RING_FLASH_LIFE
        this.shoot(e.zombie, e.player)
        break
      }
      case 'kill':
        this.burst(e.zombie)
        break
      case 'typo':
        this.shake = Math.max(this.shake, 0.12)
        for (const rig of this.rigs.values()) rig.lunge = LUNGE_TIME
        this.flashFog(FOG_TYPO, 0.12)
        break
      case 'bite':
        this.shake = Math.max(this.shake, 0.6)
        this.flashFog(FOG_BITE, 0.3)
        break
    }
  }

  private flashFog(tint: THREE.Color, life: number): void {
    this.fogTint = tint
    this.fogFlash = life
    this.fogFlashLife = life
  }

  /** Tracer from just below the camera to the zombie's torso, plus a muzzle flash at the gun end. */
  private shoot(z: Zombie, player: PlayerIndex): void {
    const arcade = this.mode === 'arcade'
    const color = arcade ? (player === 0 ? RING_P1_ARCADE : RING_P2_ARCADE) : TRACER_YELLOW
    // Arcade: P1 fires from the left, P2 from the right. Otherwise alternate hands.
    this.shotSide = arcade ? (player === 0 ? -1 : 1) : -this.shotSide
    // Start a couple of units out: any closer and perspective turns the tracer into a fat wedge.
    const fromX = this.shotSide * 0.35
    const fromY = 1.05
    const fromZ = -2.2
    const toY = 1.1 * KINDS[z.kind].scale

    const tr = this.tracers[this.nextTracer]
    this.nextTracer = (this.nextTracer + 1) % TRACER_COUNT
    const dx = z.x - fromX
    const dy = toY - fromY
    const dz = z.z - fromZ
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    tr.age = 0
    tr.mesh.visible = true
    tr.mesh.material.color.setHex(color)
    tr.mesh.material.opacity = 1
    tr.mesh.position.set(fromX + dx / 2, fromY + dy / 2, fromZ + dz / 2)
    tr.mesh.scale.set(0.02, 0.02, len)
    // Object3D.lookAt points local +Z at the target, which is the box's long axis.
    tr.mesh.lookAt(z.x, toY, z.z)

    this.muzzleAge = 0
    this.muzzle.visible = true
    this.muzzle.material.opacity = 1
    this.muzzle.material.color.setHex(arcade ? color : 0xfff2b0)
    this.muzzle.position.set(fromX, fromY, fromZ)
    this.muzzle.rotation.z = Math.random() * Math.PI
  }

  /** Voxel shatter: cubes from head, torso, arms and legs in the kind's own colours. */
  private burst(z: Zombie): void {
    const spec = KINDS[z.kind]
    const s = spec.scale
    const sx = s * spec.widthMul
    const mats = KIND_MATS[z.kind]
    const big = z.kind === 'brute' ? 1.25 : 1
    const count = BURST[z.kind]
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.nextParticle]
      this.nextParticle = (this.nextParticle + 1) % PARTICLE_COUNT
      const slot = SHATTER_SLOTS[i % SHATTER_SLOTS.length]
      p.mesh.material = slot.mat === 'gore' ? goreMat : mats[slot.mat]
      p.size = (0.06 + Math.random() * 0.14) * s * big
      p.life = PARTICLE_LIFE * (0.8 + Math.random() * 0.3)
      p.age = 0
      p.bounced = false
      p.mesh.visible = true
      p.mesh.scale.setScalar(p.size)
      p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, 0)
      p.mesh.position.set(
        z.x + slot.x * sx + (Math.random() - 0.5) * 0.2 * s,
        slot.y * s + (Math.random() - 0.5) * 0.2 * s,
        z.z + slot.z * s + (Math.random() - 0.5) * 0.2 * s,
      )
      // Outward from the body centre, upward, and a little toward the camera (+Z).
      p.vel.set(
        slot.x * 6 + (Math.random() - 0.5) * 3,
        1.8 + Math.random() * 3.2 + (slot.y - 1) * 1.2,
        0.4 + Math.random() * 2.4,
      )
      p.spin.set((Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 12)
    }
  }

  render(): void {
    this.renderer.render(this.scene, this.camera)
  }

  project(zombie: Zombie): TagAnchor {
    const v = this.tmp.set(zombie.x, KINDS[zombie.kind].headTopY + 0.35, zombie.z).project(this.camera)
    const visible = v.z <= 1 && v.x >= -1.1 && v.x <= 1.1 && v.y >= -1.1 && v.y <= 1.1
    return {
      x: (v.x * 0.5 + 0.5) * this.width,
      y: (-v.y * 0.5 + 0.5) * this.height,
      visible,
      proximity: clamp01((zombie.z - SPAWN_Z) / (BITE_Z - SPAWN_Z)),
    }
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.renderer.setSize(Math.ceil(this.width / 2), Math.ceil(this.height / 2), false)
    this.camera.aspect = this.width / this.height
    this.camera.updateProjectionMatrix()
  }

  dispose(): void {
    this.renderer.dispose()
  }
}
