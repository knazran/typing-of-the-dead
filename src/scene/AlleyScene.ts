import * as THREE from 'three'
import { BITE_Z, SPAWN_Z } from '../game/types'
import type { GameEvent, GameState, SceneApi, TagAnchor, Zombie } from '../game/types'
import { buildAlley, FOG_COLOR } from './alley'
import type { Alley } from './alley'
import { animateZombie, createZombie, KINDS } from './zombieMesh'
import type { ZombieRig } from './zombieMesh'

const CAM_POS = new THREE.Vector3(0, 1.6, 0)
const CAM_LOOK = new THREE.Vector3(0, 1.2, -10)

const RING_COLOR = 0xffe02a
const RING_P1_ARCADE = 0x5dff4f
const RING_P2_ARCADE = 0x35e0ff

const PARTICLE_COUNT = 56
const BURST = 14
const PARTICLE_LIFE = 0.7
const GRAVITY = 9

interface Particle {
  mesh: THREE.Mesh
  vel: THREE.Vector3
  age: number
}

const particleGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1)
const particleMat = new THREE.MeshBasicMaterial({ color: 0x9adf5a })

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

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const mesh = new THREE.Mesh(particleGeo, particleMat)
      mesh.visible = false
      this.scene.add(mesh)
      this.particles.push({ mesh, vel: new THREE.Vector3(), age: PARTICLE_LIFE })
    }

    this.camera.position.copy(CAM_POS)
    this.camera.lookAt(CAM_LOOK)
    this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight)
  }

  sync(state: GameState, dt: number): void {
    this.time += dt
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
      rig.root.position.set(z.x, 0, z.z)
      animateZombie(rig, z.id, t, dt)
    }
    for (const [id, rig] of this.rigs) {
      if (!live.has(id)) {
        this.scene.remove(rig.root)
        this.rigs.delete(id)
      }
    }

    // Lock-on rings.
    this.ring.material.color.setHex(state.mode === 'arcade' ? RING_P1_ARCADE : RING_COLOR)
    this.placeRing(this.ring, state, state.targetId, t)
    this.placeRing(this.ring2, state, state.p2?.targetId ?? null, t)

    // Shatter particles.
    for (const p of this.particles) {
      if (p.age >= PARTICLE_LIFE) continue
      p.age += dt
      if (p.age >= PARTICLE_LIFE) {
        p.mesh.visible = false
        continue
      }
      p.vel.y -= GRAVITY * dt
      p.mesh.position.addScaledVector(p.vel, dt)
      if (p.mesh.position.y < 0.05) {
        p.mesh.position.y = 0.05
        p.vel.y *= -0.3
      }
      p.mesh.rotation.x += dt * 8
      p.mesh.rotation.y += dt * 6
      p.mesh.scale.setScalar(1 - p.age / PARTICLE_LIFE)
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

  private placeRing(ring: THREE.Mesh, state: GameState, targetId: number | null, t: number): void {
    const target = targetId === null ? undefined : state.zombies.find((z) => z.id === targetId)
    ring.visible = Boolean(target)
    if (!target) return
    const s = KINDS[target.kind].scale * (1 + Math.sin(t * 10) * 0.08)
    ring.position.set(target.x, 0.03, target.z)
    ring.scale.set(s, s, s)
  }

  handleEvent(e: GameEvent): void {
    switch (e.type) {
      case 'hit': {
        const rig = this.rigs.get(e.zombie.id)
        if (rig) rig.flash = 0.09
        break
      }
      case 'kill':
        this.burst(e.zombie)
        break
      case 'typo':
        this.shake = Math.max(this.shake, 0.12)
        break
      case 'bite':
        this.shake = Math.max(this.shake, 0.45)
        break
    }
  }

  private burst(z: Zombie): void {
    const s = KINDS[z.kind].scale
    for (let i = 0; i < BURST; i++) {
      const p = this.particles[this.nextParticle]
      this.nextParticle = (this.nextParticle + 1) % PARTICLE_COUNT
      p.age = 0
      p.mesh.visible = true
      p.mesh.scale.setScalar(1)
      p.mesh.position.set(z.x + (Math.random() - 0.5) * 0.4 * s, (0.6 + Math.random()) * s, z.z)
      p.vel.set((Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.3) * 3)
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
