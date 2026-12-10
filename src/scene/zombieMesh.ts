import * as THREE from 'three'
import type { Zombie, ZombieKind } from '../game/types'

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
/** Traffic cone height in base-body units (sits on top of the head). */
const CONE_H = 0.3

function spec(scale: number, widthMul: number, lean: number, anim: number, skin: number, torso: number, legs: number, propH = 0): KindSpec {
  return { scale, widthMul, headTopY: (BASE_HEIGHT + propH) * scale, lean, anim, skin, torso, legs }
}

export const KINDS: Record<ZombieKind, KindSpec> = {
  walker: spec(1, 1, 0.08, 1, 0x8fb26a, 0x4a6a9a, 0x2c2a3a),
  sprinter: spec(0.85, 0.85, 0.32, 2.2, 0xa3b87a, 0xb02a2a, 0x22222a),
  brute: spec(1.45, 1.3, 0.05, 0.7, 0x7d8f6a, 0x6a5f78, 0x3a3344, CONE_H),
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

// Silly props, shared across all zombies.
const coneGeo = new THREE.ConeGeometry(0.11, CONE_H, 5).translate(0, CONE_H / 2, 0)
const coneBandGeo = new THREE.CylinderGeometry(0.064, 0.082, 0.05, 5).translate(0, 0.12, 0)
const coneMat = lambert(0xff7a1a)
const coneBandMat = lambert(0xf4f4f4)
const tieKnotGeo = new THREE.BoxGeometry(0.07, 0.07, 0.04)
const tieGeo = new THREE.BoxGeometry(0.08, 0.26, 0.03)
const tieMat = lambert(0xd01818)
const bandGeo = new THREE.BoxGeometry(0.32, 0.07, 0.32)
const bandMat = lambert(0xf2f2f2)

export interface KindMats {
  skin: THREE.Material
  torso: THREE.Material
  legs: THREE.Material
}

function kindMats(k: ZombieKind): KindMats {
  return { skin: lambert(KINDS[k].skin), torso: lambert(KINDS[k].torso), legs: lambert(KINDS[k].legs) }
}

export const KIND_MATS: Record<ZombieKind, KindMats> = {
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
  /** Seconds since this rig was created (drives the rise-from-ground spawn). */
  age: number
  /** Hit recoil timer, counts down from RECOIL_TIME. */
  recoil: number
  /** Typo lunge timer, counts down from LUNGE_TIME. */
  lunge: number
}

export const RECOIL_TIME = 0.15
export const LUNGE_TIME = 0.2
const RISE_TIME = 0.35
const RISE_DEPTH = 1.6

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

  const parts: THREE.Mesh[] = [legs, torso, head, armL, armR]

  if (kind === 'brute') {
    const cone = new THREE.Group()
    cone.position.set(0.02, 1.7, 0)
    cone.rotation.z = -0.22
    cone.rotation.x = 0.1
    const c = new THREE.Mesh(coneGeo, coneMat)
    const band = new THREE.Mesh(coneBandGeo, coneBandMat)
    cone.add(c, band)
    body.add(cone)
    parts.push(c, band)
  } else if (kind === 'walker') {
    const knot = new THREE.Mesh(tieKnotGeo, tieMat)
    knot.position.set(0, 1.36, 0.155)
    const tie = new THREE.Mesh(tieGeo, tieMat)
    tie.position.set(0, 1.19, 0.155)
    body.add(knot, tie)
    parts.push(knot, tie)
  } else {
    const band = new THREE.Mesh(bandGeo, bandMat)
    band.position.set(0, 1.6, 0)
    body.add(band)
    parts.push(band)
  }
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
    age: 0,
    recoil: 0,
    lunge: 0,
  }
}

/**
 * Place the rig at the zombie's logical position plus purely visual offsets
 * (spawn rise, hit knock-back, typo lunge) and advance the shamble. t is scene time in seconds.
 */
export function animateZombie(rig: ZombieRig, z: Zombie, t: number, dt: number): void {
  const s = KINDS[rig.kind]
  rig.age += dt
  if (rig.recoil > 0) rig.recoil = Math.max(0, rig.recoil - dt)
  if (rig.lunge > 0) rig.lunge = Math.max(0, rig.lunge - dt)

  // Spawn: rise out of the ground, easing out.
  const r = Math.min(1, rig.age / RISE_TIME)
  const riseY = -RISE_DEPTH * (1 - r) * (1 - r)

  // Hit recoil: kick to 1, spring through a small overshoot, settle at 0.
  const k = rig.recoil / RECOIL_TIME
  const recoil = k * Math.cos((1 - k) * Math.PI * 1.5)
  // Typo lunge: smooth 0 -> 1 -> 0.
  const lunge = Math.sin((rig.lunge / LUNGE_TIME) * Math.PI)

  // Knock-back is -Z (away from camera), lunge is +Z (toward camera).
  rig.root.position.set(z.x, riseY, z.z - 0.12 * recoil + 0.12 * lunge)
  // Positive rotation.x tips the head toward the camera; recoil tilts it back.
  rig.body.rotation.x = s.lean - 0.35 * recoil + 0.4 * lunge

  const p = t * 3 * s.anim + z.id * 1.7
  rig.body.position.y = Math.abs(Math.sin(p)) * 0.06 * s.scale
  rig.body.rotation.z = Math.sin(p * 0.5) * 0.09
  const swing = Math.sin(p) * 0.3
  // More negative rotation.x raises the arms from straight-forward toward up.
  const armsUp = 0.8 * lunge
  rig.armL.rotation.x = -Math.PI / 2 + swing - armsUp
  rig.armR.rotation.x = -Math.PI / 2 - swing - armsUp

  if (rig.flash > 0) rig.flash -= dt
  const want = rig.flash > 0
  if (want !== rig.flashing) {
    rig.flashing = want
    rig.parts.forEach((part, i) => (part.material = want ? FLASH_MAT : rig.baseMats[i]))
  }
}
