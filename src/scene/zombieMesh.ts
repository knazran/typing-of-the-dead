import * as THREE from 'three'
import type { ZombieKind } from '../game/types'

export interface KindSpec {
  /** Uniform scale applied to the base body (base body is 1.7 tall). */
  scale: number
  /** Extra X scale (brutes are wide, sprinters lean). */
  widthMul: number
  /** World-space top of the head at this scale. */
  headTopY: number
  /** Forward lean in radians (positive tips the head toward +Z / camera). */
  lean: number
  /** Animation speed multiplier. */
  anim: number
  skin: number
  torso: number
  legs: number
}

const BASE_HEIGHT = 1.7

function spec(scale: number, widthMul: number, lean: number, anim: number, skin: number, torso: number, legs: number): KindSpec {
  return { scale, widthMul, headTopY: BASE_HEIGHT * scale, lean, anim, skin, torso, legs }
}

export const KINDS: Record<ZombieKind, KindSpec> = {
  walker: spec(1, 1, 0.08, 1, 0x8fb26a, 0x4a6a9a, 0x2c2a3a),
  sprinter: spec(0.85, 0.85, 0.32, 2.2, 0xa3b87a, 0xb02a2a, 0x22222a),
  brute: spec(1.45, 1.3, 0.05, 0.7, 0x7d8f6a, 0x6a5f78, 0x3a3344),
}

// Shared geometry, built once. Body is 1.7 tall with origin at the feet, facing +Z.
const legsGeo = new THREE.BoxGeometry(0.42, 0.8, 0.22).translate(0, 0.4, 0)
const torsoGeo = new THREE.BoxGeometry(0.52, 0.6, 0.28).translate(0, 1.1, 0)
const headGeo = new THREE.BoxGeometry(0.3, 0.3, 0.3).translate(0, 1.55, 0)
// Arm pivots at the shoulder (top of the box); rotation.x = -PI/2 points it along +Z.
const armGeo = new THREE.BoxGeometry(0.13, 0.62, 0.13).translate(0, -0.31, 0)

function lambert(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true })
}

interface KindMats {
  skin: THREE.Material
  torso: THREE.Material
  legs: THREE.Material
}

function kindMats(k: ZombieKind): KindMats {
  return { skin: lambert(KINDS[k].skin), torso: lambert(KINDS[k].torso), legs: lambert(KINDS[k].legs) }
}

const KIND_MATS: Record<ZombieKind, KindMats> = {
  walker: kindMats('walker'),
  sprinter: kindMats('sprinter'),
  brute: kindMats('brute'),
}

/** Bright pale material swapped in for an instant on each hit. */
export const FLASH_MAT = new THREE.MeshBasicMaterial({ color: 0xfff6d0 })

export interface ZombieRig {
  root: THREE.Group
  body: THREE.Group
  armL: THREE.Mesh
  armR: THREE.Mesh
  parts: THREE.Mesh[]
  baseMats: THREE.Material[]
  kind: ZombieKind
  flash: number
  flashing: boolean
}

export function createZombie(kind: ZombieKind): ZombieRig {
  const s = KINDS[kind]
  const m = KIND_MATS[kind]
  const root = new THREE.Group()
  const body = new THREE.Group()
  body.scale.set(s.scale * s.widthMul, s.scale, s.scale)
  body.rotation.x = s.lean
  root.add(body)

  const legs = new THREE.Mesh(legsGeo, m.legs)
  const torso = new THREE.Mesh(torsoGeo, m.torso)
  const head = new THREE.Mesh(headGeo, m.skin)
  const armL = new THREE.Mesh(armGeo, m.skin)
  const armR = new THREE.Mesh(armGeo, m.skin)
  armL.position.set(-0.33, 1.36, 0)
  armR.position.set(0.33, 1.36, 0)
  armL.rotation.x = -Math.PI / 2
  armR.rotation.x = -Math.PI / 2
  body.add(legs, torso, head, armL, armR)

  const parts = [legs, torso, head, armL, armR]
  return {
    root,
    body,
    armL,
    armR,
    parts,
    baseMats: parts.map((p) => p.material as THREE.Material),
    kind,
    flash: 0,
    flashing: false,
  }
}

/** Advance shamble animation. t is scene time in seconds. */
export function animateZombie(rig: ZombieRig, id: number, t: number, dt: number): void {
  const s = KINDS[rig.kind]
  const p = t * 3 * s.anim + id * 1.7
  rig.body.position.y = Math.abs(Math.sin(p)) * 0.06 * s.scale
  rig.body.rotation.z = Math.sin(p * 0.5) * 0.09
  const swing = Math.sin(p) * 0.3
  rig.armL.rotation.x = -Math.PI / 2 + swing
  rig.armR.rotation.x = -Math.PI / 2 - swing

  if (rig.flash > 0) rig.flash -= dt
  const want = rig.flash > 0
  if (want !== rig.flashing) {
    rig.flashing = want
    rig.parts.forEach((part, i) => (part.material = want ? FLASH_MAT : rig.baseMats[i]))
  }
}
