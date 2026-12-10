import * as THREE from 'three'

export const FOG_COLOR = 0x0b1a1e

/** 64x64 brick-ish texture drawn on a canvas. Grey so material colour tints it. */
function brickTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = '#5a5a5a'
  g.fillRect(0, 0, 64, 64)
  for (let row = 0; row < 8; row++) {
    const off = row % 2 ? 8 : 0
    for (let col = -1; col < 4; col++) {
      const shade = 150 + ((row * 7 + col * 13) % 5) * 18
      g.fillStyle = `rgb(${shade},${shade},${shade})`
      g.fillRect(col * 16 + off + 1, row * 8 + 1, 14, 6)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestFilter
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** 64x64 cracked asphalt checker for the ground. */
function groundTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const v = (x + y) % 2 ? 120 : 95
      g.fillStyle = `rgb(${v},${v},${v + 8})`
      g.fillRect(x * 16, y * 16, 16, 16)
    }
  }
  g.fillStyle = 'rgb(60,60,66)'
  for (let i = 0; i < 40; i++) g.fillRect((i * 37) % 64, (i * 23) % 64, 2, 1)
  const tex = new THREE.CanvasTexture(c)
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestFilter
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(4, 30)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export interface Alley {
  /** Per-frame environment animation (lamp flicker). t in seconds. */
  update(t: number): void
}

export function buildAlley(scene: THREE.Scene): Alley {
  scene.background = new THREE.Color(FOG_COLOR)
  scene.fog = new THREE.FogExp2(FOG_COLOR, 0.036)

  scene.add(new THREE.HemisphereLight(0x5a8a90, 0x1a1020, 1.3))
  const moon = new THREE.DirectionalLight(0x9ab8d8, 0.7)
  moon.position.set(-3, 10, 4)
  scene.add(moon)

  // Ground: 8 wide, 60 long, from z=2 down to z=-58.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 60),
    new THREE.MeshLambertMaterial({ color: 0x4a5a5c, map: groundTexture() }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.set(0, 0, -28)
  scene.add(ground)

  // Buildings: box rows on each side, inner face at x = +-4.
  const brick = brickTexture()
  brick.repeat.set(2, 3)
  const wallMats = [0x5a3a34, 0x2f4a4c, 0x3e3352, 0x4a3a3a, 0x334048].map(
    (color) => new THREE.MeshLambertMaterial({ color, map: brick }),
  )
  const winMats = [0xffc86a, 0x7ae0d0, 0xff9a5a].map((color) => new THREE.MeshBasicMaterial({ color }))
  const winGeo = new THREE.PlaneGeometry(0.9, 1.1)
  const depth = 2
  for (const side of [-1, 1]) {
    let z = 2
    let i = side === -1 ? 0 : 2
    while (z > -60) {
      const len = 5 + ((i * 3) % 5)
      const h = 5 + ((i * 7) % 8)
      const b = new THREE.Mesh(new THREE.BoxGeometry(depth, h, len), wallMats[i % wallMats.length])
      b.position.set(side * (4 + depth / 2), h / 2, z - len / 2)
      scene.add(b)
      // A lit window on most buildings, on the inner face.
      if (i % 3 !== 1) {
        const w = new THREE.Mesh(winGeo, winMats[i % winMats.length])
        w.position.set(side * 3.98, 2.6 + (i % 3) * 1.4, z - len / 2 + ((i % 2) - 0.5))
        w.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2
        scene.add(w)
      }
      z -= len
      i++
    }
  }

  // Back wall closing the alley.
  const back = new THREE.Mesh(new THREE.BoxGeometry(8, 14, 1), wallMats[2])
  back.position.set(0, 7, -58.5)
  scene.add(back)

  // Dumpsters.
  const dumpGeo = new THREE.BoxGeometry(1.0, 1.1, 1.8)
  const dumpMat = new THREE.MeshLambertMaterial({ color: 0x2f5a3a, flatShading: true })
  const lidGeo = new THREE.BoxGeometry(1.1, 0.08, 1.9)
  const lidMat = new THREE.MeshLambertMaterial({ color: 0x1e3a26 })
  for (const [x, z, tilt] of [
    [-3.4, -6, 0.15],
    [3.4, -17, -0.3],
    [-3.4, -27, 0],
  ]) {
    const d = new THREE.Mesh(dumpGeo, dumpMat)
    d.position.set(x, 0.55, z)
    scene.add(d)
    const lid = new THREE.Mesh(lidGeo, lidMat)
    lid.position.set(x, 1.14, z)
    lid.rotation.z = tilt
    scene.add(lid)
  }

  // Crates.
  const crateGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7)
  const crateMat = new THREE.MeshLambertMaterial({ color: 0x7a5a36, map: brick })
  for (const [x, y, z, r] of [
    [3.5, 0.35, -4, 0.2],
    [3.4, 0.35, -4.8, -0.1],
    [3.45, 1.05, -4.4, 0.4],
    [-3.5, 0.35, -12, 0.3],
    [3.5, 0.35, -23, 0],
  ]) {
    const c = new THREE.Mesh(crateGeo, crateMat)
    c.position.set(x, y, z)
    c.rotation.y = r
    scene.add(c)
  }

  // Sodium streetlamp on the left wall.
  const poleMat = new THREE.MeshLambertMaterial({ color: 0x222228 })
  const pole = new THREE.Mesh(new THREE.BoxGeometry(0.15, 4.2, 0.15), poleMat)
  pole.position.set(-3.7, 2.1, -9)
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.1, 0.1), poleMat)
  arm.position.set(-3.25, 4.15, -9)
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffa040 })
  const lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.3), lampMat)
  lampHead.position.set(-2.8, 4.05, -9)
  scene.add(pole, arm, lampHead)
  const lampLight = new THREE.PointLight(0xff9a3a, 18, 14, 1.6)
  lampLight.position.set(-2.8, 3.8, -9)
  scene.add(lampLight)

  // Magenta neon sign deeper in, on the right wall.
  const neon = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 2.2), new THREE.MeshBasicMaterial({ color: 0xff3aa0 }))
  neon.position.set(3.95, 3.4, -20)
  scene.add(neon)
  const neonLight = new THREE.PointLight(0xff3aa0, 10, 10, 1.6)
  neonLight.position.set(3.3, 3.2, -20)
  scene.add(neonLight)

  const lampOn = new THREE.Color(0xffa040)
  const lampOff = new THREE.Color(0x4a2a10)
  return {
    update(t: number) {
      // Mostly on, with irregular short drop-outs.
      const off = Math.sin(t * 13.1) + Math.sin(t * 7.3) + Math.sin(t * 2.9) > 2.1
      lampLight.intensity = off ? 2 : 18
      lampMat.color.copy(off ? lampOff : lampOn)
      neonLight.intensity = 9 + Math.sin(t * 30) * 1.5
    },
  }
}
