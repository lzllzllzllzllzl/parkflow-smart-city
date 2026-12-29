import type { TwinSpotState, VisualScenario } from '../domain/parkflow'

export const CAPACITY = 5500

export type Scenario = VisualScenario
export type CameraView = 'overview' | 'entrance' | 'aisle' | 'transfer'
export type LayerKey = 'cars' | 'sensors' | 'route'
export type SpotKind = 'standard' | 'accessible' | 'ev'
export type SpotState = TwinSpotState

export interface ScenarioMeta {
  label: string
  shortLabel: string
  description: string
}

export const SCENARIOS: Record<Scenario, ScenarioMeta> = {
  clear: {
    label: '晴天工作日',
    shortLabel: '晴天',
    description: '仅用于城市视觉环境，不参与 SAE-CRB 预测。',
  },
  rain: {
    label: '雨天工作日',
    shortLabel: '雨天',
    description: '仅用于城市视觉环境，不参与 SAE-CRB 预测。',
  },
  event: {
    label: '大型活动日',
    shortLabel: '活动日',
    description: '仅用于城市视觉环境，不参与 SAE-CRB 预测。',
  },
}

export interface ParkingSpot {
  id: number
  code: string
  row: number
  col: number
  kind: SpotKind
  x: number
  z: number
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const hash = (value: number) => {
  const raw = Math.sin(value * 12.9898 + 78.233) * 43758.5453
  return raw - Math.floor(raw)
}

export function createParkingSpots(): ParkingSpot[] {
  const spots: ParkingSpot[] = []
  const rows = 6
  const cols = 12

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const id = row * cols + col
      const kind: SpotKind =
        row === 0 && col < 2
          ? 'accessible'
          : row === rows - 1 && col >= cols - 2
            ? 'ev'
            : 'standard'
      spots.push({
        id,
        code: `${String.fromCharCode(65 + row)}-${String(col + 1).padStart(2, '0')}`,
        row,
        col,
        kind,
        x: (col - (cols - 1) / 2) * 1.62,
        z: (row - (rows - 1) / 2) * 2.55,
      })
    }
  }

  return spots
}

export function getSpotStates(
  spots: ParkingSpot[],
  available: number,
  slot: number,
  recommendedSpotId: number | null,
  reservedSpotIds: number[] = [],
): SpotState[] {
  const occupiedRatio = clamp(1 - available / CAPACITY, 0, 1)
  const occupiedCount = Math.round(occupiedRatio * spots.length)
  const ordered = [...spots].sort(
    (a, b) => hash(a.id * 31 + slot * 7) - hash(b.id * 31 + slot * 7),
  )
  const occupied = new Set(ordered.slice(0, occupiedCount).map((spot) => spot.id))
  const reserved = new Set(reservedSpotIds)

  return spots.map((spot) => {
    if (occupied.has(spot.id)) return 'occupied'
    if (reserved.has(spot.id)) return 'reserved'
    if (spot.id === recommendedSpotId) return 'recommended'
    return 'available'
  })
}

export function chooseRecommendedSpot(
  spots: ParkingSpot[],
  states: SpotState[],
  actionId: number,
): number | null {
  const candidates = spots.filter((spot) => states[spot.id] === 'available')
  const targetRow = actionId === 1 ? 0 : actionId === 2 ? 5 : 3
  candidates.sort((a, b) => {
    const scoreA = Math.abs(a.row - targetRow) * 2 + Math.abs(a.col - 5.5)
    const scoreB = Math.abs(b.row - targetRow) * 2 + Math.abs(b.col - 5.5)
    return scoreA - scoreB
  })
  return candidates[0]?.id ?? null
}

export function slotToTime(slot: number) {
  const minutes = slot * 15
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

export function formatNumber(value: number, digits = 0) {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(value)
}
