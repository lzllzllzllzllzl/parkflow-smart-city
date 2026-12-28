import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  CAPACITY,
  createParkingSpots,
  type CameraView,
  type LayerKey,
  type Scenario,
  type SpotState,
} from '../lib/simulation'

interface ParkingSceneProps {
  scenario: Scenario
  slot: number
  available: number
  northAvailable: number
  southAvailable: number
  spotStates: SpotState[]
  recommendedSpot: number
  selectedSpot: number | null
  cameraView: CameraView
  layers: Record<LayerKey, boolean>
  policyApplied: boolean
  alertActive: boolean
  watchActive: boolean
  onSelectSpot: (spotId: number | null) => void
}

interface SpotVisual {
  id: number
  surface: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>
  car: THREE.Group
}

interface TrafficCar {
  mesh: THREE.Group
  offset: number
  speed: number
}

interface World {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
  controls: OrbitControls
  spots: SpotVisual[]
  sensorGroups: THREE.Group[]
  sensorRings: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[]
  routeGroup: THREE.Group
  routeCurve: THREE.CatmullRomCurve3 | null
  routeDot: THREE.Mesh | null
  selectionRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  recommendedRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  rainPositions: Float32Array
  traffic: TrafficCar[]
  trafficCurve: THREE.CatmullRomCurve3
  dataLinkGroup: THREE.Group
  dataLinks: { curve: THREE.CatmullRomCurve3; dot: THREE.Mesh }[]
  sun: THREE.DirectionalLight
  hemi: THREE.HemisphereLight
  cameraGoal: THREE.Vector3 | null
  targetGoal: THREE.Vector3 | null
}

const CAMERA_VIEWS: Record<
  CameraView,
  { position: [number, number, number]; target: [number, number, number] }
> = {
  overview: { position: [36, 30, 40], target: [4, 1.8, -2.5] },
  entrance: { position: [15, 8.5, 22], target: [0, 1.2, 3.5] },
  aisle: { position: [11.5, 6.2, 13], target: [0, 0.6, -0.5] },
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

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
    color: '#c7d0cb',
    roughness: 0.62,
    metalness: 0.16,
  })
  const glass = new THREE.MeshStandardMaterial({
    color: '#7598a8',
    roughness: 0.24,
    metalness: 0.55,
  })

  for (let level = 0; level < 8; level += 1) {
    const width = (3.05 - level * 0.17) * scale
    const height = 2.15 * scale
    const section = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, width),
      concrete,
    )
    section.position.y = (height / 2 + level * height) * scale
    section.castShadow = true
    section.receiveShadow = true
    group.add(section)

    const windowStrip = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.46, height * 0.68, 0.06),
      glass,
    )
    windowStrip.position.set(
      0,
      section.position.y,
      (width / 2 + 0.02) * scale,
    )
    group.add(windowStrip)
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
    new THREE.MeshStandardMaterial({ color: '#aab6ae', roughness: 0.7 }),
  )
  roof.position.y = height + 0.18
  group.add(roof)

  const windowMaterial = new THREE.MeshStandardMaterial({
    color: '#6f96a6',
    emissive: '#254657',
    emissiveIntensity: 0.22,
    roughness: 0.24,
    metalness: 0.5,
  })
  const rows = Math.max(2, Math.floor(height / 2.2))
  for (let row = 0; row < rows; row += 1) {
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.76, 0.34, 0.05),
      windowMaterial,
    )
    strip.position.set(0, 1.3 + row * 2.05, depth / 2 + 0.03)
    group.add(strip)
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
  const width = cols * 1.45 + 1.4
  const depth = rows * 2.25 + 1.4
  const pad = new THREE.Mesh(
    new THREE.BoxGeometry(width, 0.1, depth),
    new THREE.MeshStandardMaterial({ color: '#97a39a', roughness: 0.92 }),
  )
  pad.position.y = 0.01
  pad.receiveShadow = true
  group.add(pad)

  const lineMaterial = new THREE.MeshStandardMaterial({
    color: '#e7ebe2',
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
          color: (row + col) % 4 === 0 ? accent : '#c4d7cc',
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

      if ((row * cols + col) % 3 !== 0) {
        const car = createCar(carColors[(row * cols + col) % carColors.length])
        car.scale.setScalar(0.82)
        car.position.set(px, 0.08, pz)
        group.add(car)
      }
    }
  }
  group.position.set(x, 0, z)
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
  scene.background = new THREE.Color('#e8eee7')
  scene.fog = new THREE.Fog('#e8eee7', 48, 92)

  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 160)
  camera.position.set(...CAMERA_VIEWS.overview.position)

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.domElement.setAttribute('aria-label', '可交互的 KLCC 停车数字孪生 3D 场景')
  mount.appendChild(renderer.domElement)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(...CAMERA_VIEWS.overview.target)
  controls.enableDamping = true
  controls.dampingFactor = 0.07
  controls.minDistance = 10
  controls.maxDistance = 58
  controls.maxPolarAngle = Math.PI / 2.15
  controls.minPolarAngle = Math.PI / 7
  controls.enablePan = true

  const hemi = new THREE.HemisphereLight('#eaf4ff', '#6c776d', 2.1)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight('#fff4dc', 2.8)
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
  scene.add(sun)

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(90, 70),
    new THREE.MeshStandardMaterial({ color: '#d7ded5', roughness: 1 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.12
  ground.receiveShadow = true
  scene.add(ground)

  const roadMaterial = new THREE.MeshStandardMaterial({
    color: '#59645e',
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
    color: '#e9e5cf',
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

  const lot = new THREE.Mesh(
    new THREE.BoxGeometry(23.4, 0.12, 17.2),
    new THREE.MeshStandardMaterial({ color: '#9ba79e', roughness: 0.9 }),
  )
  lot.position.y = -0.01
  lot.receiveShadow = true
  scene.add(lot)

  const curbMaterial = new THREE.MeshStandardMaterial({
    color: '#d8d8cc',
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
    new THREE.MeshStandardMaterial({ color: '#7d8981', roughness: 0.9 }),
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
  const carColors = ['#e7ece8', '#34443d', '#7f9aa8', '#c95f4b', '#d6b56d', '#5c6f7d']

  spots.forEach((spot) => {
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 2.36),
      new THREE.MeshStandardMaterial({ color: '#e9ece4', roughness: 0.9 }),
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
        color: '#5f95ff',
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
  const towerRight = createTower(-9.8, -19.2, 0.94)
  scene.add(towerLeft, towerRight)
  const skyBridge = new THREE.Mesh(
    new THREE.BoxGeometry(7.8, 0.55, 0.7),
    new THREE.MeshStandardMaterial({
      color: '#9fb4ba',
      roughness: 0.3,
      metalness: 0.45,
    }),
  )
  skyBridge.position.set(-13.65, 15.4, -18.8)
  scene.add(skyBridge)

  scene.add(createAncillaryLot(20.5, -9, 5, 3, '#b8cceb'))
  scene.add(createAncillaryLot(20.5, 6.5, 5, 3, '#d8c9a8'))

  const cityBuildings = [
    createBuilding(-6.5, -14.5, 5.4, 4.2, 8.5, '#b9c4bc'),
    createBuilding(2.5, -15.5, 6.2, 4.6, 11.5, '#aebcb4'),
    createBuilding(11.5, -17, 5.2, 4.4, 7.2, '#c7cec5'),
    createBuilding(27.5, -18, 6.4, 5.2, 13.5, '#9faea6'),
    createBuilding(28.2, -2, 5.6, 6.2, 9.2, '#b4c0b8'),
    createBuilding(27.8, 10.5, 6.8, 4.8, 6.8, '#c3cbc2'),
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
  const traffic: TrafficCar[] = []
  for (let index = 0; index < 8; index += 1) {
    const mesh = createCar(carColors[(index + 2) % carColors.length])
    mesh.scale.setScalar(0.9)
    scene.add(mesh)
    traffic.push({
      mesh,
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
    camera,
    renderer,
    controls,
    spots: spotVisuals,
    sensorGroups,
    sensorRings,
    routeGroup,
    routeCurve: null,
    routeDot: null,
    selectionRing,
    recommendedRing,
    rain,
    rainPositions: positions,
    traffic,
    trafficCurve,
    dataLinkGroup,
    dataLinks,
    sun,
    hemi,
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

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return

    const world = buildWorld(mount)
    worldRef.current = world
    let frame = 0
    let previousTime = performance.now()

    const resize = () => {
      const width = mount.clientWidth
      const height = mount.clientHeight
      if (!width || !height) return
      world.camera.aspect = width / height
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
      propsRef.current.onSelectSpot(spotId ?? null)
    }
    const onPointerMove = (event: PointerEvent) => {
      world.renderer.domElement.style.cursor = pickSpot(event) ? 'pointer' : 'grab'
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

      if (world.cameraGoal && world.targetGoal) {
        world.camera.position.lerp(world.cameraGoal, 0.065)
        world.controls.target.lerp(world.targetGoal, 0.065)
        if (
          world.camera.position.distanceTo(world.cameraGoal) < 0.04 &&
          world.controls.target.distanceTo(world.targetGoal) < 0.04
        ) {
          world.cameraGoal = null
          world.targetGoal = null
        }
      }

      world.sensorRings.forEach((ring, index) => {
        const pulse = (time * 0.00055 + index * 0.17) % 1
        ring.scale.setScalar(0.8 + pulse * 1.9)
        ring.material.opacity = (1 - pulse) * 0.5
      })

      world.recommendedRing.scale.setScalar(1 + Math.sin(time * 0.003) * 0.08)
      world.recommendedRing.material.opacity = current.policyApplied
        ? 0.95
        : 0.55 + Math.sin(time * 0.003) * 0.18

      if (world.routeCurve && world.routeDot) {
        const progress = (time * 0.00009) % 1
        world.routeDot.position.copy(world.routeCurve.getPointAt(progress))
      }

      world.traffic.forEach((car) => {
        const progress = (time * 0.000018 * car.speed + car.offset) % 1
        const point = world.trafficCurve.getPointAt(progress)
        const tangent = world.trafficCurve.getTangentAt(progress)
        car.mesh.position.copy(point)
        car.mesh.rotation.y = Math.atan2(tangent.x, tangent.z)
      })

      world.dataLinks.forEach((link, index) => {
        const progress = (time * 0.00012 + index * 0.23) % 1
        link.dot.position.copy(link.curve.getPointAt(progress))
      })

      if (world.rain.visible) {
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
          projected.z < 1 &&
          screenX > 30 &&
          screenX < width - 30 &&
          screenY > 30 &&
          screenY < height - 30
        label.style.transform = `translate(-50%, -50%) translate(${screenX}px, ${screenY}px)`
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
      const state = props.spotStates[index]
      const material = spot.surface.material
      if (state === 'recommended') {
        material.color.set('#2f6fed')
        material.emissive.set('#123c8a')
        material.emissiveIntensity = 0.45
      } else if (state === 'occupied') {
        material.color.set('#65736b')
        material.emissive.set('#000000')
        material.emissiveIntensity = 0
      } else {
        material.color.set('#cfe7dc')
        material.emissive.set('#0c3d2e')
        material.emissiveIntensity = 0.08
      }
      spot.car.visible = state === 'occupied' && props.layers.cars
    })

    const recommended = world.spots[props.recommendedSpot]
    const routeColor = props.alertActive
      ? '#dc2626'
      : props.watchActive
        ? '#d97706'
        : '#2f6fed'
    world.recommendedRing.material.color.set(routeColor)

    if (props.alertActive) {
      world.recommendedRing.position.set(20.5, 0.12, -9)
    } else if (recommended) {
      world.recommendedRing.position.set(
        recommended.surface.position.x,
        0.095,
        recommended.surface.position.z,
      )
    }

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

    disposeGroup(world.routeGroup)
    world.routeCurve = null
    world.routeDot = null
    if (recommended || props.alertActive) {
      const start = new THREE.Vector3(0, 0.16, 9.2)
      const end = props.alertActive
        ? new THREE.Vector3(20.5, 0.16, -9)
        : new THREE.Vector3(
            recommended!.surface.position.x,
            0.16,
            recommended!.surface.position.z,
          )
      const middle = props.alertActive
        ? new THREE.Vector3(14, 0.16, 2.2)
        : new THREE.Vector3(
            end.x * 0.35,
            0.16,
            Math.max(2.4, end.z + 2.2),
          )
      world.routeCurve = new THREE.CatmullRomCurve3([start, middle, end])
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(world.routeCurve, 48, 0.055, 6, false),
        new THREE.MeshStandardMaterial({
          color: props.policyApplied ? routeColor : '#9bb6df',
          emissive: routeColor,
          emissiveIntensity: props.policyApplied ? 0.9 : 0.25,
          transparent: true,
          opacity: props.policyApplied ? 0.98 : 0.55,
          roughness: 0.3,
        }),
      )
      world.routeGroup.add(tube)
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 12, 12),
        new THREE.MeshStandardMaterial({
          color: '#ffffff',
          emissive: routeColor,
          emissiveIntensity: 1.5,
        }),
      )
      world.routeGroup.add(dot)
      world.routeDot = dot
    }
    world.routeGroup.visible = props.layers.route
  }, [
    props.available,
    props.slot,
    props.recommendedSpot,
    props.selectedSpot,
    props.layers.cars,
    props.layers.sensors,
    props.layers.route,
    props.policyApplied,
    props.alertActive,
    props.watchActive,
  ])

  useEffect(() => {
    const world = worldRef.current
    if (!world) return

    const hour = props.slot / 4
    const daylight = clamp(Math.sin(((hour - 6) / 12) * Math.PI), 0.06, 1)
    const dayColor = new THREE.Color(
      props.scenario === 'rain'
        ? '#cbd7d2'
        : props.scenario === 'event'
          ? '#eee8dc'
          : '#e8eee7',
    )
    const nightColor = new THREE.Color('#101b24')
    const background = nightColor.clone().lerp(dayColor, daylight)
    world.scene.background = background
    if (world.scene.fog instanceof THREE.Fog) {
      world.scene.fog.color.copy(background)
    }
    world.hemi.intensity = 0.45 + daylight * (props.scenario === 'rain' ? 1.25 : 1.65)
    world.sun.intensity = 0.22 + daylight * (props.scenario === 'rain' ? 1.85 : 2.65)
    world.sun.color.set(props.scenario === 'event' ? '#ffd9a8' : '#fff4dc')
    world.rain.visible = props.scenario === 'rain'
  }, [props.scenario, props.slot])

  return (
    <div className="parking-scene" ref={mountRef}>
      <div className="scene-vignette" />
      <div className="scene-corner-label">
        <span className="scene-corner-dot" />
        KLCC · HISTORICAL REPLAY
      </div>
      <div className="scene-scale-label">REAL P-01 · SIMULATED P-02/03 · 15 MIN GRID</div>
      <div
        className={`city-map-label ${props.alertActive ? 'alert' : props.watchActive ? 'watch' : ''}`}
        ref={(element) => { labelRefs.current[0] = element }}
      >
        <span>P-01 · REAL</span>
        <strong>KLCC MAIN</strong>
        <em>{Math.round((1 - props.available / CAPACITY) * 100)}%</em>
      </div>
      <div
        className={`city-map-label ${props.alertActive ? 'recommended' : ''}`}
        ref={(element) => { labelRefs.current[1] = element }}
      >
        <span>P-02 · SIM</span>
        <strong>NORTH DECK</strong>
        <em>{Math.round((1 - props.northAvailable / 4200) * 100)}%</em>
      </div>
      <div className="city-map-label" ref={(element) => { labelRefs.current[2] = element }}>
        <span>P-03 · SIM</span>
        <strong>SOUTH LOT</strong>
        <em>{Math.round((1 - props.southAvailable / 3600) * 100)}%</em>
      </div>
    </div>
  )
}
