import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  CAPACITY,
  createParkingSpots,
  type CameraView,
  type LayerKey,
  type Scenario,
} from '../lib/simulation'
import type { ParkingNetworkState, TwinFrame } from '../domain/parkflow'

interface ParkingSceneProps {
  scenario: Scenario
  slot: number
  frame: TwinFrame
  selectedSpot: number | null
  cameraView: CameraView
  layers: Record<LayerKey, boolean>
  showRisk: boolean
  onSelectSpot?: (spotId: number | null) => void
}

interface SpotVisual {
  id: number
  surface: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>
  car: THREE.Group
}

interface TrafficCar {
  mesh: THREE.Group
  marker: THREE.Mesh
  offset: number
  speed: number
}

interface World {
  scene: THREE.Scene
  fog: THREE.Fog
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
  controls: OrbitControls
  spots: SpotVisual[]
  sensorGroups: THREE.Group[]
  sensorRings: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[]
  routeGroup: THREE.Group
  routeCurve: THREE.CatmullRomCurve3 | null
  routeDots: THREE.Mesh[]
  routeStart: number
  mainOutline: THREE.Group
  northOutline: THREE.Group
  northLotCars: THREE.Group[]
  southLotCars: THREE.Group[]
  selectionRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  recommendedRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  rainPositions: Float32Array
  traffic: TrafficCar[]
  trafficCurve: THREE.CatmullRomCurve3
  overflowTrafficCurve: THREE.CatmullRomCurve3
  dataLinkGroup: THREE.Group
  dataLinks: { curve: THREE.CatmullRomCurve3; dot: THREE.Mesh }[]
  sun: THREE.DirectionalLight
  hemi: THREE.HemisphereLight
  fill: THREE.DirectionalLight
  groundMaterial: THREE.MeshStandardMaterial
  roadMaterial: THREE.MeshStandardMaterial
  grid: THREE.GridHelper
  cameraGoal: THREE.Vector3 | null
  targetGoal: THREE.Vector3 | null
}

const CAMERA_VIEWS: Record<
  CameraView,
  { position: [number, number, number]; target: [number, number, number] }
> = {
  overview: { position: [32.4, 30.4, 45.6], target: [4.8, 2.6, -4.1] },
  entrance: { position: [15, 8.5, 22], target: [0, 1.2, 3.5] },
  aisle: { position: [11.5, 6.2, 13], target: [0, 0.6, -0.5] },
  transfer: { position: [24, 29, 35], target: [8.2, 1.5, -0.8] },
}

const ROUTE_COLORS = { planned: '#ffb66c', active: '#63efd3' }
const DAY_PALETTES = {
  clear: { sky: '#8fbde0', horizon: '#e1eee6', glow: '#fff1c9', ground: '#8ca399', road: '#65727d' },
  rain: { sky: '#8299af', horizon: '#c4d4de', glow: '#dee5ed', ground: '#8296a0', road: '#53616e' },
  event: { sky: '#94b9d8', horizon: '#f3e8d7', glow: '#ffe1b3', ground: '#95a49a', road: '#697780' },
} as const
const OVERFLOW_WAYPOINTS = [
  [0, 0.19, 10.5],
  [11.6, 0.19, 10.5],
  [14, 0.19, 8.4],
  [14, 0.19, -6.7],
  [16.3, 0.19, -9],
  [20.5, 0.19, -9],
] as const

const getLotAvailable = (state: ParkingNetworkState, lotId: string) => {
  const lot = state.lots.find((candidate) => candidate.lotId === lotId)
  if (!lot) throw new Error(`Parking scene state is missing ${lotId}`)
  return lot.available
}

const createCar = (color: string) => {
  const group = new THREE.Group()
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.32,
    metalness: 0.28,
  })
  const glassMaterial = new THREE.MeshStandardMaterial({
    color: '#b9d5dd',
    roughness: 0.16,
    metalness: 0.5,
  })
  const tireMaterial = new THREE.MeshStandardMaterial({
    color: '#202622',
    roughness: 0.9,
  })

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.02, 0.36, 1.86),
    bodyMaterial,
  )
  body.position.y = 0.34
  body.castShadow = true
  group.add(body)

  const cabin = new THREE.Mesh(
    new THREE.BoxGeometry(0.84, 0.32, 0.92),
    glassMaterial,
  )
  cabin.position.set(0, 0.65, -0.08)
  cabin.castShadow = true
  group.add(cabin)

  const wheelGeometry = new THREE.CylinderGeometry(0.19, 0.19, 0.12, 10)
  for (const x of [-0.52, 0.52]) {
    for (const z of [-0.58, 0.58]) {
      const wheel = new THREE.Mesh(wheelGeometry, tireMaterial)
      wheel.rotation.z = Math.PI / 2
      wheel.position.set(x, 0.22, z)
      group.add(wheel)
    }
  }

  const headlightMaterial = new THREE.MeshStandardMaterial({
    color: '#fff4cf',
    emissive: '#fff0b3',
    emissiveIntensity: 0.8,
  })
  for (const x of [-0.31, 0.31]) {
    const light = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.1, 0.04),
      headlightMaterial,
    )
    light.position.set(x, 0.37, 0.94)
    group.add(light)
  }

  return group
}

const createTower = (x: number, z: number, scale: number) => {
  const group = new THREE.Group()
  const concrete = new THREE.MeshStandardMaterial({
    color: '#8fa8ba',
    roughness: 0.48,
    metalness: 0.24,
  })
  const glass = new THREE.MeshStandardMaterial({
    color: '#5191a8',
    emissive: '#26485f',
    emissiveIntensity: 0.45,
    roughness: 0.31,
  })

  for (let level = 0; level < 8; level += 1) {
    const radius = (2.05 - level * 0.14) * scale
    const height = 2.15 * scale
    const section = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, height, 8),
      concrete,
    )
    section.position.y = height / 2 + level * height
    section.castShadow = true
    section.receiveShadow = true
    group.add(section)

    const bandGeometry = new THREE.CylinderGeometry(radius + 0.034, radius + 0.034, height * 0.19, 8)
    for (const offset of [-0.29, 0, 0.29]) {
      const band = new THREE.Mesh(bandGeometry, glass)
      band.position.y = section.position.y + height * offset
      group.add(band)
    }
  }

  const crown = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.16, 4.2 * scale, 8),
    concrete,
  )
  crown.position.y = (17.2 + 2.1) * scale
  group.add(crown)

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 8, 8),
    new THREE.MeshStandardMaterial({
      color: '#dceef4',
      emissive: '#9fdcf4',
      emissiveIntensity: 1.2,
    }),
  )
  beacon.position.y = (17.2 + 4.2) * scale
  group.add(beacon)

  group.position.set(x, 0, z)
  return group
}

const createTree = (x: number, z: number, scale = 1) => {
  const group = new THREE.Group()
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.15, 1.2, 7),
    new THREE.MeshStandardMaterial({ color: '#6f5b45', roughness: 1 }),
  )
  trunk.position.y = 0.6
  group.add(trunk)

  const crown = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.78, 1),
    new THREE.MeshStandardMaterial({ color: '#4f7d63', roughness: 0.9 }),
  )
  crown.position.y = 1.55
  crown.scale.set(1, 1.18, 1)
  crown.castShadow = true
  group.add(crown)

  group.position.set(x, 0, z)
  group.scale.setScalar(scale)
  return group
}

const createLamp = (x: number, z: number) => {
  const group = new THREE.Group()
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.07, 3.4, 8),
    new THREE.MeshStandardMaterial({ color: '#46534c', roughness: 0.6 }),
  )
  pole.position.y = 1.7
  group.add(pole)

  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.12, 0.24),
    new THREE.MeshStandardMaterial({
      color: '#e9f0e8',
      emissive: '#ffe8ad',
      emissiveIntensity: 0.5,
    }),
  )
  head.position.set(0.18, 3.42, 0)
  group.add(head)
  group.position.set(x, 0, z)
  return group
}

const createBuilding = (
  x: number,
  z: number,
  width: number,
  depth: number,
  height: number,
  color: string,
) => {
  const group = new THREE.Group()
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.58,
    metalness: 0.18,
  })
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    material,
  )
  body.position.y = height / 2
  body.castShadow = true
  body.receiveShadow = true
  group.add(body)

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(width * 0.72, 0.35, depth * 0.72),
    new THREE.MeshStandardMaterial({ color: '#536a7d', roughness: 0.7 }),
  )
  roof.position.y = height + 0.18
  group.add(roof)

  const windowMaterial = new THREE.MeshStandardMaterial({
    color: '#80a5bd',
    emissive: '#3a7193',
    emissiveIntensity: 0.45,
    roughness: 0.35,
  })
  const warmWindow = new THREE.MeshStandardMaterial({
    color: '#d1b68a',
    emissive: '#b27b3d',
    emissiveIntensity: 0.46,
    roughness: 0.35,
  })
  const rows = Math.max(2, Math.floor(height / 2.2))
  const frontWindow = new THREE.BoxGeometry(width * 0.75, 0.28, 0.06)
  const sideWindow = new THREE.BoxGeometry(0.06, 0.28, depth * 0.72)
  for (let row = 0; row < rows; row += 1) {
    const y = 1.25 + row * 2.05
    const front = new THREE.Mesh(frontWindow, (row + Math.round(x)) % 4 === 0 ? warmWindow : windowMaterial)
    front.position.set(0, y, depth / 2 + 0.029)
    const side = new THREE.Mesh(sideWindow, windowMaterial)
    side.position.set(width / 2 + 0.029, y, 0)
    group.add(front, side)
  }
  group.position.set(x, 0, z)
  return group
}

const createAncillaryLot = (
  x: number,
  z: number,
  cols: number,
  rows: number,
  accent: string,
) => {
  const group = new THREE.Group()
  const cars: THREE.Group[] = []
  const width = cols * 1.45 + 1.4
  const depth = rows * 2.25 + 1.4
  const pad = new THREE.Mesh(
    new THREE.BoxGeometry(width, 0.1, depth),
    new THREE.MeshStandardMaterial({ color: '#415569', roughness: 0.92 }),
  )
  pad.position.y = 0.01
  pad.receiveShadow = true
  group.add(pad)

  const lineMaterial = new THREE.MeshStandardMaterial({
    color: '#9ab3c2',
    roughness: 0.8,
  })
  const carColors = ['#e7ece8', '#34443d', '#7f9aa8', '#c95f4b', '#d6b56d']
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const px = (col - (cols - 1) / 2) * 1.45
      const pz = (row - (rows - 1) / 2) * 2.25
      const bay = new THREE.Mesh(
        new THREE.PlaneGeometry(1.32, 2.08),
        new THREE.MeshStandardMaterial({
          color: (row + col) % 4 === 0 ? accent : '#6d8b98',
          roughness: 0.85,
        }),
      )
      bay.rotation.x = -Math.PI / 2
      bay.position.set(px, 0.075, pz)
      group.add(bay)

      const line = new THREE.Mesh(
        new THREE.BoxGeometry(0.035, 0.02, 2.12),
        lineMaterial,
      )
      line.position.set(px - 0.69, 0.09, pz)
      group.add(line)

      const car = createCar(carColors[(row * cols + col) % carColors.length])
      car.scale.setScalar(0.82)
      car.position.set(px, 0.08, pz)
      group.add(car)
      cars.push(car)
    }
  }
  group.position.set(x, 0, z)
  return { group, cars }
}

const createLotOutline = (x: number, z: number, width: number, depth: number, color: string) => {
  const group = new THREE.Group()
  const material = new THREE.MeshBasicMaterial({ color, toneMapped: false })
  const horizontal = new THREE.BoxGeometry(width, 0.024, 0.105)
  const vertical = new THREE.BoxGeometry(0.105, 0.024, depth)
  for (const direction of [-1, 1]) {
    const edgeX = new THREE.Mesh(horizontal, material)
    edgeX.position.z = (depth / 2) * direction
    const edgeZ = new THREE.Mesh(vertical, material)
    edgeZ.position.x = (width / 2) * direction
    group.add(edgeX, edgeZ)
  }
  group.position.set(x, 0.17, z)
  group.visible = false
  return group
}

const createSensor = (x: number, z: number) => {
  const group = new THREE.Group()
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.06, 2.5, 8),
    new THREE.MeshStandardMaterial({ color: '#3d4b44', roughness: 0.55 }),
  )
  pole.position.y = 1.25
  group.add(pole)

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 12, 12),
    new THREE.MeshStandardMaterial({
      color: '#8cc9ff',
      emissive: '#2f6fed',
      emissiveIntensity: 1.4,
    }),
  )
  head.position.y = 2.55
  group.add(head)

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.37, 32),
    new THREE.MeshBasicMaterial({
      color: '#2f6fed',
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.06
  group.add(ring)

  group.position.set(x, 0, z)
  return { group, ring }
}

const createRain = () => {
  const count = 720
  const positions = new Float32Array(count * 6)
  for (let index = 0; index < count; index += 1) {
    const offset = index * 6
    const x = (Math.random() - 0.5) * 46
    const y = Math.random() * 24
    const z = (Math.random() - 0.5) * 34
    positions[offset] = x
    positions[offset + 1] = y
    positions[offset + 2] = z
    positions[offset + 3] = x - 0.08
    positions[offset + 4] = y - 0.55
    positions[offset + 5] = z
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const material = new THREE.LineBasicMaterial({
    color: '#7d9fae',
    transparent: true,
    opacity: 0.58,
  })
  const rain = new THREE.LineSegments(geometry, material)
  rain.visible = false
  return { rain, positions }
}

const disposeGroup = (group: THREE.Group) => {
  group.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
      object.geometry.dispose()
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      materials.forEach((material) => material.dispose())
    }
  })
  group.clear()
}

const buildWorld = (mount: HTMLDivElement): World => {
  const scene = new THREE.Scene()
  const fog = new THREE.Fog('#192e43', 46, 112)
  scene.fog = fog

  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 160)
  camera.position.set(...CAMERA_VIEWS.overview.position)

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.domElement.setAttribute('aria-label', '可交互的 KLCC 停车数字孪生 3D 场景')
  mount.appendChild(renderer.domElement)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(...CAMERA_VIEWS.overview.target)
  controls.enableDamping = true
  controls.dampingFactor = 0.07
  controls.minDistance = 10
  controls.maxDistance = 76
  controls.maxPolarAngle = Math.PI / 2.15
  controls.minPolarAngle = Math.PI / 7
  controls.enablePan = true

  const hemi = new THREE.HemisphereLight('#d1eaff', '#607a68', 2.05)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight('#fff1d9', 2.4)
  sun.position.set(-16, 28, 18)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.left = -34
  sun.shadow.camera.right = 34
  sun.shadow.camera.top = 30
  sun.shadow.camera.bottom = -30
  sun.shadow.camera.near = 1
  sun.shadow.camera.far = 80
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.025
  scene.add(sun)
  const fill = new THREE.DirectionalLight('#b8ddff', 0.95)
  fill.position.set(24, 15, -18)
  scene.add(fill)

  const groundMaterial = new THREE.MeshStandardMaterial({ color: '#8ca399', roughness: 1, transparent: true })
  groundMaterial.onBeforeCompile = (shader) => {
    // Blend the distant ground into the sky behind the canvas.
    shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', `
      #include <fog_fragment>
      #ifdef USE_FOG
        gl_FragColor.a *= 1.0 - fogFactor;
      #endif
    `)
  }
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(280, 260), groundMaterial)
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.12
  ground.receiveShadow = true
  scene.add(ground)
  const grid = new THREE.GridHelper(110, 55, '#b4d6db', '#b4d6db')
  grid.position.y = -0.10
  grid.material.transparent = true
  grid.material.opacity = 0.28
  grid.material.depthWrite = false
  scene.add(grid)

  const roadMaterial = new THREE.MeshStandardMaterial({
    color: '#243140',
    roughness: 0.94,
  })
  const mainRoad = new THREE.Mesh(new THREE.BoxGeometry(48, 0.1, 6.4), roadMaterial)
  mainRoad.position.set(0, -0.02, 12.2)
  mainRoad.receiveShadow = true
  scene.add(mainRoad)

  const sideRoad = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.1, 34), roadMaterial)
  sideRoad.position.set(-17.2, -0.02, -1)
  sideRoad.receiveShadow = true
  scene.add(sideRoad)

  const crossRoad = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.1, 34), roadMaterial)
  crossRoad.position.set(14, -0.02, -1)
  crossRoad.receiveShadow = true
  scene.add(crossRoad)

  const laneMaterial = new THREE.MeshStandardMaterial({
    color: '#a1abb4',
    roughness: 0.8,
  })

  for (let z = -16; z <= 14; z += 3.2) {
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.02, 1.35), laneMaterial)
    dash.position.set(14, 0.045, z)
    scene.add(dash)
  }

  for (let x = -21; x <= 21; x += 3.2) {
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.02, 0.09), laneMaterial)
    dash.position.set(x, 0.045, 12.2)
    scene.add(dash)
  }

  const stripe = new THREE.BoxGeometry(0.19, 0.012, 1.34)
  for (const z of [9.95, 14.45]) {
    for (let x = -1.18; x <= 1.18; x += 0.39) {
      const crossing = new THREE.Mesh(stripe, laneMaterial)
      crossing.position.set(x, 0.045, z)
      scene.add(crossing)
    }
  }

  const lot = new THREE.Mesh(
    new THREE.BoxGeometry(23.4, 0.12, 17.2),
    new THREE.MeshStandardMaterial({ color: '#41536a', roughness: 0.9 }),
  )
  lot.position.y = -0.01
  lot.receiveShadow = true
  scene.add(lot)

  const plantingStrip = new THREE.Mesh(
    new THREE.BoxGeometry(21.5, 0.1, 1.7),
    new THREE.MeshStandardMaterial({ color: '#6c8e70', roughness: 1 }),
  )
  plantingStrip.position.set(0, -0.04, -10.45)
  plantingStrip.receiveShadow = true
  scene.add(plantingStrip)

  const curbMaterial = new THREE.MeshStandardMaterial({
    color: '#92a6b4',
    roughness: 0.9,
  })
  for (const z of [-8.8, 8.8]) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(24, 0.18, 0.28), curbMaterial)
    curb.position.set(0, 0.06, z)
    curb.receiveShadow = true
    scene.add(curb)
  }
  for (const x of [-11.9, 11.9]) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, 17.6), curbMaterial)
    curb.position.set(x, 0.06, 0)
    curb.receiveShadow = true
    scene.add(curb)
  }

  const entryPad = new THREE.Mesh(
    new THREE.BoxGeometry(4.2, 0.1, 3.2),
    new THREE.MeshStandardMaterial({ color: '#52677b', roughness: 0.9 }),
  )
  entryPad.position.set(0, 0.01, 9.5)
  entryPad.receiveShadow = true
  scene.add(entryPad)

  const gateMaterial = new THREE.MeshStandardMaterial({
    color: '#eef0e8',
    roughness: 0.5,
    metalness: 0.2,
  })
  for (const x of [-1.65, 1.65]) {
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 1.25, 0.28),
      gateMaterial,
    )
    post.position.set(x, 0.62, 9.4)
    post.castShadow = true
    scene.add(post)
  }
  const barrier = new THREE.Mesh(
    new THREE.BoxGeometry(3.3, 0.12, 0.12),
    new THREE.MeshStandardMaterial({ color: '#e66f51', roughness: 0.5 }),
  )
  barrier.position.set(0, 1.15, 9.4)
  barrier.rotation.z = -0.08
  scene.add(barrier)

  const spots = createParkingSpots()
  const spotVisuals: SpotVisual[] = []
  const carColors = ['#d8e3ee', '#d3dce0', '#6193b4', '#bb695d', '#d3a46c', '#75879a']

  spots.forEach((spot) => {
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 2.36),
      new THREE.MeshStandardMaterial({ color: '#95a8b6', roughness: 0.9 }),
    )
    base.rotation.x = -Math.PI / 2
    base.position.set(spot.x, 0.065, spot.z)
    base.receiveShadow = true
    scene.add(base)

    const surfaceMaterial = new THREE.MeshStandardMaterial({
      color: '#cfe7dc',
      roughness: 0.82,
      emissive: '#000000',
    })
    const surface = new THREE.Mesh(
      new THREE.PlaneGeometry(1.38, 2.22),
      surfaceMaterial,
    )
    surface.rotation.x = -Math.PI / 2
    surface.position.set(spot.x, 0.075, spot.z)
    surface.receiveShadow = true
    surface.userData.spotId = spot.id
    scene.add(surface)

    const car = createCar(carColors[spot.id % carColors.length])
    car.position.set(spot.x, 0.08, spot.z)
    car.rotation.y = spot.row % 2 === 0 ? 0 : Math.PI
    scene.add(car)

    spotVisuals.push({ id: spot.id, surface, car })
  })

  const sensorPositions = [
    [-9.8, -6.5],
    [0, -6.5],
    [9.8, -6.5],
    [-9.8, 6.5],
    [0, 6.5],
    [9.8, 6.5],
  ]
  const sensorGroups: THREE.Group[] = []
  const sensorRings: World['sensorRings'] = []
  sensorPositions.forEach(([x, z]) => {
    const { group, ring } = createSensor(x, z)
    scene.add(group)
    sensorGroups.push(group)
    sensorRings.push(ring)
  })

  const dataLinkGroup = new THREE.Group()
  scene.add(dataLinkGroup)
  const dataLinks: World['dataLinks'] = []
  const dataLinkPaths = [
    [new THREE.Vector3(0, 0.5, -6.5), new THREE.Vector3(20.5, 0.5, -9)],
    [new THREE.Vector3(9.8, 0.5, 6.5), new THREE.Vector3(20.5, 0.5, 6.5)],
    [new THREE.Vector3(-9.8, 0.5, -6.5), new THREE.Vector3(-13.65, 12, -18.8)],
    [new THREE.Vector3(9.8, 0.5, -6.5), new THREE.Vector3(27.5, 5, -18)],
  ]
  dataLinkPaths.forEach(([start, end], index) => {
    const middle = start.clone().lerp(end, 0.5)
    middle.y += 2.4 + index * 0.35
    const curve = new THREE.CatmullRomCurve3([start, middle, end])
    const geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(48))
    const line = new THREE.Line(
      geometry,
      new THREE.LineDashedMaterial({
          color: '#78c7ea',
        transparent: true,
        opacity: 0.38,
        dashSize: 0.32,
        gapSize: 0.22,
      }),
    )
    line.computeLineDistances()
    dataLinkGroup.add(line)
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 10, 10),
      new THREE.MeshStandardMaterial({
        color: '#dbe9ff',
        emissive: '#2f6fed',
        emissiveIntensity: 1.6,
      }),
    )
    dataLinkGroup.add(dot)
    dataLinks.push({ curve, dot })
  })

  const towerLeft = createTower(-17.5, -18.5, 1)
  const towerRight = createTower(-9.8, -19.2, 1)
  scene.add(towerLeft, towerRight)
  const skyBridge = new THREE.Mesh(
    new THREE.BoxGeometry(7.8, 0.55, 0.7),
    new THREE.MeshStandardMaterial({
      color: '#9cbac9',
      roughness: 0.3,
      metalness: 0.45,
    }),
  )
  skyBridge.position.set(-13.65, 10.65, -18.8)
  scene.add(skyBridge)

  const northLot = createAncillaryLot(20.5, -9, 5, 3, '#7595b0')
  const southLot = createAncillaryLot(20.5, 6.5, 5, 3, '#92929d')
  const mainOutline = createLotOutline(0, 0, 24.4, 18, ROUTE_COLORS.planned)
  const northOutline = createLotOutline(20.5, -9, 8.9, 8.4, ROUTE_COLORS.active)
  scene.add(northLot.group, southLot.group, mainOutline, northOutline)

  const cityBuildings = [
    createBuilding(-5.4, -14.5, 5.4, 4.2, 7.4, '#516479'),
    createBuilding(2.5, -15.5, 6.2, 4.6, 11.5, '#5f7186'),
    createBuilding(11.5, -17, 5.2, 4.4, 7.2, '#425b72'),
    createBuilding(27.5, -18, 6.4, 5.2, 13.5, '#5a6a81'),
    createBuilding(28.2, -2, 5.6, 6.2, 9.2, '#526e80'),
    createBuilding(27.8, 10.5, 6.8, 4.8, 6.8, '#445b72'),
  ]
  cityBuildings.forEach((building) => scene.add(building))

  const treePositions = [
    [-13.4, 8.4],
    [-13.4, 3.5],
    [-13.4, -2.5],
    [13.4, 8.4],
    [13.4, 3.2],
    [13.4, -3.2],
    [8.8, -10.4],
    [2.8, -10.4],
    [-3.2, -10.4],
    [-9.2, -10.4],
  ]
  treePositions.forEach(([x, z], index) => {
    scene.add(createTree(x, z, 0.85 + (index % 3) * 0.08))
  })

  for (const [x, z] of [
    [-12.8, 10.2],
    [12.8, 10.2],
    [-12.8, -8.8],
    [12.8, -8.8],
  ]) {
    scene.add(createLamp(x, z))
  }

  const trafficCurve = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(-22, 0.16, 10.4),
      new THREE.Vector3(22, 0.16, 10.4),
      new THREE.Vector3(22, 0.16, 14),
      new THREE.Vector3(-22, 0.16, 14),
    ],
    true,
    'catmullrom',
    0.08,
  )
  const overflowTrafficCurve = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(-22, 0.16, 10.5),
      ...OVERFLOW_WAYPOINTS.map(([x, , z]) => new THREE.Vector3(x, 0.16, z)),
    ],
  )
  const traffic: TrafficCar[] = []
  const markerGeometry = new THREE.SphereGeometry(0.135, 10, 10)
  const markerMaterial = new THREE.MeshBasicMaterial({ color: ROUTE_COLORS.active, toneMapped: false })
  for (let index = 0; index < 8; index += 1) {
    const mesh = createCar(carColors[(index + 2) % carColors.length])
    const marker = new THREE.Mesh(markerGeometry, markerMaterial)
    marker.position.y = 0.98
    marker.visible = false
    mesh.add(marker)
    mesh.scale.setScalar(0.9)
    scene.add(mesh)
    traffic.push({
      mesh,
      marker,
      offset: index / 8,
      speed: 0.75 + (index % 3) * 0.12,
    })
  }

  const { rain, positions } = createRain()
  scene.add(rain)

  const routeGroup = new THREE.Group()
  scene.add(routeGroup)

  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(0.62, 0.76, 40),
    new THREE.MeshBasicMaterial({
      color: '#f59e0b',
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  )
  selectionRing.rotation.x = -Math.PI / 2
  selectionRing.visible = false
  scene.add(selectionRing)

  const recommendedRing = new THREE.Mesh(
    new THREE.RingGeometry(0.58, 0.74, 40),
    new THREE.MeshBasicMaterial({
      color: '#2f6fed',
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  )
  recommendedRing.rotation.x = -Math.PI / 2
  scene.add(recommendedRing)

  return {
    scene,
    fog,
    camera,
    renderer,
    controls,
    spots: spotVisuals,
    sensorGroups,
    sensorRings,
    routeGroup,
    routeCurve: null,
    routeDots: [],
    routeStart: 0,
    mainOutline,
    northOutline,
    northLotCars: northLot.cars,
    southLotCars: southLot.cars,
    selectionRing,
    recommendedRing,
    rain,
    rainPositions: positions,
    traffic,
    trafficCurve,
    overflowTrafficCurve,
    dataLinkGroup,
    dataLinks,
    sun,
    hemi,
    fill,
    groundMaterial,
    roadMaterial,
    grid,
    cameraGoal: null,
    targetGoal: null,
  }
}

export default function ParkingScene(props: ParkingSceneProps) {
  const mountRef = useRef<HTMLDivElement>(null)
  const labelRefs = useRef<Array<HTMLDivElement | null>>([])
  const worldRef = useRef<World | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  const available = getLotAvailable(props.frame.projected, 'P-01')
  const northAvailable = getLotAvailable(props.frame.projected, 'P-02')
  const southAvailable = getLotAvailable(props.frame.projected, 'P-03')
  const spotStates = props.frame.spotStates
  const recommendedSpot = props.frame.recommendedSpot
  const diverted = (props.frame.execution?.metrics.divertedVehicles ?? 0) > 0
  const alertActive = props.showRisk && props.frame.riskLevel === 'alert'
  const watchActive = props.showRisk && props.frame.riskLevel === 'watch'
  const overflowRoute = alertActive && (props.frame.decision?.parameters.divertedVehicles ?? 0) > 0

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return

    const world = buildWorld(mount)
    worldRef.current = world
    let frame = 0
    let previousTime = performance.now()
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

    const resize = () => {
      const width = mount.clientWidth
      const height = mount.clientHeight
      if (!width || !height) return
      world.camera.aspect = width / height
      world.camera.fov = THREE.MathUtils.radToDeg(
        2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(19)) * Math.max(1, 1.44 / world.camera.aspect)),
      )
      world.camera.updateProjectionMatrix()
      world.renderer.setSize(width, height, false)
    }
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(mount)
    resize()

    const clearCameraGoal = () => {
      world.cameraGoal = null
      world.targetGoal = null
    }
    world.controls.addEventListener('start', clearCameraGoal)

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    let pointerDown = { x: 0, y: 0 }

    const pickSpot = (event: PointerEvent) => {
      const rect = world.renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, world.camera)
      const intersections = raycaster.intersectObjects(
        world.spots.map((spot) => spot.surface),
      )
      return intersections[0]?.object.userData.spotId as number | undefined
    }

    const onPointerDown = (event: PointerEvent) => {
      pointerDown = { x: event.clientX, y: event.clientY }
    }
    const onPointerUp = (event: PointerEvent) => {
      const distance = Math.hypot(
        event.clientX - pointerDown.x,
        event.clientY - pointerDown.y,
      )
      if (distance > 6) return
      const spotId = pickSpot(event)
      propsRef.current.onSelectSpot?.(spotId ?? null)
    }
    const onPointerMove = (event: PointerEvent) => {
      world.renderer.domElement.style.cursor = propsRef.current.onSelectSpot && pickSpot(event) !== undefined
        ? 'pointer'
        : 'grab'
    }

    world.renderer.domElement.addEventListener('pointerdown', onPointerDown)
    world.renderer.domElement.addEventListener('pointerup', onPointerUp)
    world.renderer.domElement.addEventListener('pointermove', onPointerMove)

    const labelAnchors = [
      new THREE.Vector3(0, 1.4, 0),
      new THREE.Vector3(20.5, 1.4, -9),
      new THREE.Vector3(20.5, 1.4, 6.5),
    ]
    const projected = new THREE.Vector3()

    const animate = (time: number) => {
      const delta = Math.min(50, time - previousTime)
      previousTime = time
      const current = propsRef.current
      const motionTime = reducedMotion.matches ? 0 : time
      const routeTime = reducedMotion.matches ? 0 : Math.max(0, time - world.routeStart)

      if (world.cameraGoal && world.targetGoal) {
        const ease = reducedMotion.matches ? 1 : 1 - Math.exp(-delta / 205)
        world.camera.position.lerp(world.cameraGoal, ease)
        world.controls.target.lerp(world.targetGoal, ease)
        if (
          world.camera.position.distanceTo(world.cameraGoal) < 0.04 &&
          world.controls.target.distanceTo(world.targetGoal) < 0.04
        ) {
          world.cameraGoal = null
          world.targetGoal = null
        }
      }

      world.sensorRings.forEach((ring, index) => {
        const pulse = (motionTime * 0.00055 + index * 0.17) % 1
        ring.scale.setScalar(0.8 + pulse * 1.9)
        ring.material.opacity = (1 - pulse) * 0.5
      })

      world.recommendedRing.scale.setScalar(1 + Math.sin(motionTime * 0.003) * 0.08)
      world.recommendedRing.material.opacity = current.frame.execution?.status === 'executed'
        ? 0.95
        : 0.55 + Math.sin(motionTime * 0.003) * 0.18

      const routeCurve = world.routeCurve
      if (routeCurve) {
        world.routeDots.forEach((dot, index) => {
          const progress = (routeTime * 0.00023 + index / world.routeDots.length) % 1
          routeCurve.getPointAt(progress, dot.position)
        })
      }

      world.traffic.forEach((car, index) => {
        const vehicle = current.frame.vehicles[index]
        const diverted = vehicle?.state === 'diverted'
        const queued = vehicle?.state === 'queued'
        car.marker.visible = diverted
        const curve = diverted ? world.overflowTrafficCurve : world.trafficCurve
        const speedFactor = queued ? 0.35 : 1
        const progress = diverted
          ? (0.29 + routeTime * 0.000105 + car.offset * 0.65) % 1
          : (motionTime * 0.000018 * car.speed * speedFactor + car.offset) % 1
        const point = curve.getPointAt(progress)
        const tangent = curve.getTangentAt(progress)
        car.mesh.position.copy(point)
        car.mesh.rotation.y = Math.atan2(tangent.x, tangent.z)
      })

      world.dataLinks.forEach((link, index) => {
        const progress = (motionTime * 0.00012 + index * 0.23) % 1
        link.dot.position.copy(link.curve.getPointAt(progress))
      })

      if (world.rain.visible && !reducedMotion.matches) {
        const positions = world.rainPositions
        for (let index = 0; index < positions.length; index += 6) {
          positions[index + 1] -= delta * 0.012
          positions[index + 4] -= delta * 0.012
          if (positions[index + 1] < 0) {
            positions[index + 1] = 22
            positions[index + 4] = 21.45
          }
        }
        world.rain.geometry.attributes.position.needsUpdate = true
      }

      world.controls.update()

      labelRefs.current.forEach((label, index) => {
        if (!label) return
        projected.copy(labelAnchors[index]).project(world.camera)
        const width = mount.clientWidth
        const height = mount.clientHeight
        const screenX = (projected.x * 0.5 + 0.5) * width
        const screenY = (-projected.y * 0.5 + 0.5) * height
        const visible =
          Math.abs(projected.z) < 1 &&
          screenX > 48 &&
          screenX < width - 48 &&
          screenY > 54 &&
          screenY < height - 30
        label.style.transform = `translate(-50%, -100%) translate(${screenX}px, ${screenY}px)`
        label.style.opacity = visible ? '1' : '0'
      })

      world.renderer.render(world.scene, world.camera)
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)

    return () => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      world.controls.removeEventListener('start', clearCameraGoal)
      world.renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      world.renderer.domElement.removeEventListener('pointerup', onPointerUp)
      world.renderer.domElement.removeEventListener('pointermove', onPointerMove)
      world.controls.dispose()
      world.scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
          object.geometry.dispose()
          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material]
          materials.forEach((material) => material.dispose())
        }
      })
      world.renderer.dispose()
      world.renderer.domElement.remove()
      worldRef.current = null
    }
  }, [])

  useEffect(() => {
    const world = worldRef.current
    if (!world) return
    const view = CAMERA_VIEWS[props.cameraView]
    world.cameraGoal = new THREE.Vector3(...view.position)
    world.targetGoal = new THREE.Vector3(...view.target)
  }, [props.cameraView])

  useEffect(() => {
    const world = worldRef.current
    if (!world) return

    world.spots.forEach((spot, index) => {
      const state = spotStates[index]
      const material = spot.surface.material
      if (state === 'recommended') {
        material.color.set('#50cddd')
        material.emissive.set('#155468')
        material.emissiveIntensity = 0.45
      } else if (state === 'reserved') {
        material.color.set('#f4c76b')
        material.emissive.set('#7c4a03')
        material.emissiveIntensity = 0.35
      } else if (state === 'occupied') {
        material.color.set('#45566b')
        material.emissive.set('#000000')
        material.emissiveIntensity = 0
      } else {
        material.color.set('#609d95')
        material.emissive.set('#1c6b58')
        material.emissiveIntensity = 0.15
      }
      spot.car.visible = state === 'occupied' && props.layers.cars
    })

    if (props.selectedSpot !== null) {
      const selected = world.spots[props.selectedSpot]
      if (selected) {
        world.selectionRing.position.set(
          selected.surface.position.x,
          0.105,
          selected.surface.position.z,
        )
        world.selectionRing.visible = true
      }
    } else {
      world.selectionRing.visible = false
    }

    world.sensorGroups.forEach((group) => {
      group.visible = props.layers.sensors
    })
    world.dataLinkGroup.visible = props.layers.sensors
    world.traffic.forEach(({ mesh }) => { mesh.visible = props.layers.cars })

    for (const [cars, ratio] of [
      [world.northLotCars, 1 - northAvailable / 4200],
      [world.southLotCars, 1 - southAvailable / 3600],
    ] as const) {
      const occupied = Math.round(ratio * cars.length)
      cars.forEach((car, index) => { car.visible = props.layers.cars && index < occupied })
    }
  }, [spotStates, northAvailable, southAvailable, props.selectedSpot, props.layers.cars, props.layers.sensors])

  useEffect(() => {
    const world = worldRef.current
    if (!world) return

    world.mainOutline.visible = alertActive && !diverted
    world.northOutline.visible = props.layers.route && diverted
    world.routeGroup.visible = props.layers.route

    disposeGroup(world.routeGroup)
    world.routeCurve = null
    world.routeDots = []

    const end = world.spots[recommendedSpot ?? -1]?.surface.position
    let path: THREE.Vector3[]
    if (overflowRoute) {
      path = OVERFLOW_WAYPOINTS.map((point) => new THREE.Vector3(...point))
    } else if (end) {
      path = [
        new THREE.Vector3(0, 0.16, 9.2),
        new THREE.Vector3(end.x * 0.35, 0.16, Math.max(2.4, end.z + 2.2)),
        new THREE.Vector3(end.x, 0.16, end.z),
      ]
    } else {
      world.recommendedRing.visible = false
      return
    }

    const color = overflowRoute && !diverted ? ROUTE_COLORS.planned : ROUTE_COLORS.active
    const routeCurve = new THREE.CatmullRomCurve3(path)
    const routeEnd = path[path.length - 1]
    world.recommendedRing.material.color.set(color)
    world.recommendedRing.position.set(routeEnd.x, 0.14, routeEnd.z)
    world.recommendedRing.visible = props.layers.route
    world.routeCurve = routeCurve
    world.routeStart = performance.now()

    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(routeCurve, 96, overflowRoute ? 0.115 : 0.06, 8, false),
      new THREE.MeshBasicMaterial({ color, toneMapped: false }),
    )
    world.routeGroup.add(tube)
    if (overflowRoute) {
      const glow = new THREE.Mesh(
        new THREE.TubeGeometry(routeCurve, 96, 0.35, 8, false),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.17, depthWrite: false, toneMapped: false }),
      )
      world.routeGroup.add(glow)
    }
    const dotGeometry = new THREE.SphereGeometry(overflowRoute ? 0.21 : 0.13, 10, 10)
    const dotMaterial = new THREE.MeshBasicMaterial({ color: '#edfffc', toneMapped: false })
    for (let index = 0; index < (overflowRoute ? 5 : 1); index += 1) {
      const dot = new THREE.Mesh(
        dotGeometry,
        dotMaterial,
      )
      world.routeGroup.add(dot)
      world.routeDots.push(dot)
    }
  }, [recommendedSpot, overflowRoute, diverted, alertActive, props.layers.route])

  useEffect(() => {
    const world = worldRef.current
    const mount = mountRef.current
    if (!world || !mount) return

    const hour = props.slot / 4
    const daylight = THREE.MathUtils.smoothstep(hour, 6.2, 8.5) *
      (1 - THREE.MathUtils.smoothstep(hour, 17.5, 19.8))
    const twilight = Math.sin(daylight * Math.PI) * 0.62
    const raining = props.scenario === 'rain'
    const palette = DAY_PALETTES[props.scenario]
    const blend = (night: string, day: string) =>
      new THREE.Color(night).lerp(new THREE.Color(day), daylight)

    const sky = blend('#0c1b32', palette.sky)
    const horizon = blend('#243b50', palette.horizon)
      .lerp(new THREE.Color(raining ? '#93a5bc' : '#f2ae87'), twilight)
    const glow = blend('#263e60', palette.glow)
    mount.style.setProperty('--sky-top', `#${sky.getHexString()}`)
    mount.style.setProperty('--sky-horizon', `#${horizon.getHexString()}`)
    mount.style.setProperty('--sky-glow', `#${glow.getHexString()}`)
    mount.style.setProperty('--daylight', String(daylight))
    mount.dataset.light = daylight >= 0.52 ? 'day' : 'night'

    world.fog.color.copy(horizon)
    world.fog.near = raining ? 43 : 58
    world.fog.far = raining ? 95 : 123
    world.groundMaterial.color.copy(blend('#2f4659', palette.ground))
    world.roadMaterial.color.copy(blend('#293645', palette.road))
    world.grid.material.opacity = 0.08 + daylight * 0.065
    world.hemi.intensity = 0.83 + daylight * (raining ? 1.04 : 1.32)
    world.sun.intensity = 0.28 + daylight * (raining ? 0.9 : 2.18)
    world.sun.color.copy(blend('#a9c5ff', '#fff4dc')
      .lerp(new THREE.Color(raining ? '#d5e2ef' : '#ffba81'), twilight))
    world.sun.position.x = THREE.MathUtils.lerp(-25, 24, THREE.MathUtils.clamp((hour - 7) / 12, 0, 1))
    world.fill.intensity = 0.56 + daylight * 0.42
    world.rain.visible = raining
  }, [props.scenario, props.slot])

  return (
    <div className="parking-scene" ref={mountRef}>
      <div className="scene-vignette" />
      <div
        className={`city-map-label main-lot ${diverted ? 'diverted' : alertActive || watchActive ? 'alert' : ''}`}
        ref={(element) => { labelRefs.current[0] = element }}
      >
        <span>P-01</span>
        <strong>KLCC 主场</strong>
        <em>{((1 - available / CAPACITY) * 100).toFixed(1)}%</em>
        <small>{diverted ? '模拟' : '实测'}</small>
      </div>
      <div
        className={`city-map-label ${diverted ? 'diverted' : overflowRoute ? 'alert' : ''}`}
        ref={(element) => { labelRefs.current[1] = element }}
      >
        <span>P-02</span>
        <strong>北场</strong>
        <em>{((1 - northAvailable / 4200) * 100).toFixed(1)}%</em>
        <small>模拟</small>
      </div>
      <div className="city-map-label" ref={(element) => { labelRefs.current[2] = element }}>
        <span>P-03</span>
        <strong>南场</strong>
        <em>{((1 - southAvailable / 3600) * 100).toFixed(1)}%</em>
        <small>模拟</small>
      </div>
    </div>
  )
}
