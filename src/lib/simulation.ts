export const CAPACITY = 5500
export const SLOT_COUNT = 96
export const SPOT_COUNT = 72

export type Scenario = 'clear' | 'rain' | 'event'
export type ForecastModel = 'adaptive' | 'persistence' | 'movingAverage'
export type CameraView = 'overview' | 'entrance' | 'aisle'
export type LayerKey = 'cars' | 'sensors' | 'route'
export type SpotKind = 'standard' | 'accessible' | 'ev'
export type SpotState = 'available' | 'occupied' | 'recommended'

export interface ScenarioMeta {
  label: string
  shortLabel: string
  description: string
  demandFactor: number
}

export const SCENARIOS: Record<Scenario, ScenarioMeta> = {
  clear: {
    label: '晴天工作日',
    shortLabel: '晴天',
    description: 'KLCC 常规通勤与午间出行 pattern',
    demandFactor: 1,
  },
  rain: {
    label: '雨天工作日',
    shortLabel: '雨天',
    description: '短时到达增加，搜索与排队时间上升',
    demandFactor: 0.88,
  },
  event: {
    label: '大型活动日',
    shortLabel: '活动日',
    description: '晚间需求叠加，容量压力显著增加',
    demandFactor: 1.22,
  },
}

export const MODEL_META: Record<
  ForecastModel,
  { label: string; shortLabel: string; description: string }
> = {
  adaptive: {
    label: 'Adaptive Ensemble',
    shortLabel: '自适应集成',
    description: '历史 profile + 近期水平 + 局部趋势',
  },
  persistence: {
    label: 'Persistence',
    shortLabel: '持久性基线',
    description: '用上一个 15 分钟值作为预测',
  },
  movingAverage: {
    label: 'Moving Average',
    shortLabel: '移动平均',
    description: '最近 4 个时间片的平滑均值',
  },
}

export interface PolicyAction {
  id: number
  label: string
  shortLabel: string
  description: string
  color: string
}

export const POLICY_ACTIONS: PolicyAction[] = [
  {
    id: 0,
    label: '常规入口引导',
    shortLabel: '常规引导',
    description: '保持当前入口分流，适合低占用和需求平稳时段。',
    color: '#5f6b64',
  },
  {
    id: 1,
    label: '北入口分流',
    shortLabel: '北入口分流',
    description: '将部分到达车辆引向北侧入口，降低主入口排队。',
    color: '#2f6fed',
  },
  {
    id: 2,
    label: '备用停车场推荐',
    shortLabel: '备用场推荐',
    description: '高占用时把溢出需求导向附近备用停车场。',
    color: '#d97706',
  },
  {
    id: 3,
    label: '预约车位保留',
    shortLabel: '预约保留',
    description: '为即将到达的预约车辆保留近入口车位，减少绕行。',
    color: '#0f766e',
  },
]

export interface Dataset {
  history: number[][]
  current: number[]
}

export interface ModelMetrics {
  mae: number
  rmse: number
  r2: number
  wape: number
}

export interface PolicyRecommendation {
  action: PolicyAction
  confidence: number
  qValues: number[]
  stateKey: string
}

export interface QLearningResult {
  qTable: Record<string, number[]>
  rewardHistory: number[]
  episodes: number
  states: number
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

const average = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0

const gaussian = (value: number, mean: number, sigma: number) =>
  Math.exp(-0.5 * ((value - mean) / sigma) ** 2)

const hash = (value: number) => {
  const raw = Math.sin(value * 12.9898 + 78.233) * 43758.5453
  return raw - Math.floor(raw)
}

const isWeekend = (dayOffset: number) => {
  const weekday = ((dayOffset + 5) % 7 + 7) % 7
  return weekday >= 5
}

export function generateDay(scenario: Scenario, dayOffset = 0): number[] {
  const values: number[] = []
  const scenarioFactor = SCENARIOS[scenario].demandFactor
  const weekendFactor = isWeekend(dayOffset) ? 0.84 : 1

  for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
    const hour = slot / 4
    const morning = 2550 * gaussian(hour, 9.4, 1.75)
    const midday = 2050 * gaussian(hour, 13.2, 2.35)
    const evening = 3350 * gaussian(hour, 19.1, 2.25)
    const eventBoost =
      scenario === 'event' ? 1050 * gaussian(hour, 20, 2.8) : 0
    const noise =
      120 * Math.sin(slot * 1.71 + dayOffset * 0.9) +
      75 * Math.sin(slot * 0.53 + dayOffset * 1.7)

    const occupancy = clamp(
      (780 + morning + midday + evening) * scenarioFactor * weekendFactor +
        eventBoost +
        noise,
      140,
      5250,
    )

    values.push(Math.round(CAPACITY - occupancy))
  }

  return values
}

export function generateDataset(scenario: Scenario): Dataset {
  const history = Array.from({ length: 7 }, (_, index) =>
    generateDay(scenario, index - 7),
  )
  return {
    history,
    current: generateDay(scenario, 0),
  }
}

export function forecastSeries(
  actual: number[],
  history: number[][],
  model: ForecastModel,
): number[] {
  const profile = actual.map((_, slot) =>
    average(history.map((day) => day[slot] ?? actual[slot])),
  )

  return actual.map((_, slot) => {
    if (model === 'persistence') {
      return slot === 0 ? profile[slot] : actual[slot - 1]
    }

    if (model === 'movingAverage') {
      if (slot === 0) return profile[slot]
      return average(actual.slice(Math.max(0, slot - 4), slot))
    }

    const recent = slot === 0 ? profile[slot] : actual[slot - 1]
    const previous = slot > 1 ? actual[slot - 2] : recent
    const trend = (recent - previous) * 2
    return clamp(
      recent * 0.75 + (recent + trend) * 0.1 + profile[slot] * 0.15,
      0,
      CAPACITY,
    )
  })
}

export function calculateMetrics(
  actual: number[],
  predicted: number[],
): ModelMetrics {
  const count = actual.length
  const residuals = actual.map((value, index) => value - predicted[index])
  const sse = residuals.reduce((sum, value) => sum + value ** 2, 0)
  const mae = average(residuals.map(Math.abs))
  const meanActual = average(actual)
  const sst = actual.reduce((sum, value) => sum + (value - meanActual) ** 2, 0)

  return {
    mae,
    rmse: Math.sqrt(sse / count),
    r2: sst === 0 ? 1 : 1 - sse / sst,
    wape: (residuals.reduce((sum, value) => sum + Math.abs(value), 0) /
      actual.reduce((sum, value) => sum + Math.abs(value), 0)) *
      100,
  }
}

const scenarioIndex = (scenario: Scenario) =>
  scenario === 'clear' ? 0 : scenario === 'rain' ? 1 : 2

const encodeState = (slot: number, occupancy: number, scenario: Scenario) => {
  const timeBin = Math.min(11, Math.floor(slot / 8))
  const occupancyBin = Math.min(4, Math.floor((occupancy / CAPACITY) * 5))
  return `${timeBin}:${occupancyBin}:${scenarioIndex(scenario)}`
}

const actionSearchFactor = [1, 0.72, 0.48, 0.82]
const actionCongestionFactor = [1, 0.62, 0.38, 0.78]
const actionCost = [0, 0.08, 0.18, 0.05]

const computeReward = (
  occupancy: number,
  nextOccupancy: number,
  action: number,
) => {
  const load = occupancy / CAPACITY
  const arrivalPressure = Math.max(0, nextOccupancy - occupancy) / 120
  const searchPressure = 0.35 + load * 2.4
  const congestionPressure = 0.18 + load * 1.8
  const overflowPenalty = Math.max(0, load - 0.88) * 12
  const reserveBonus =
    action === 3 && nextOccupancy < occupancy ? 0.12 : 0

  return (
    1.5 +
    arrivalPressure * 0.25 -
    searchPressure * actionSearchFactor[action] -
    congestionPressure * actionCongestionFactor[action] -
    actionCost[action] -
    overflowPenalty +
    reserveBonus
  )
}

export function trainQLearning(
  available: number[],
  scenario: Scenario,
): QLearningResult {
  const qTable: Record<string, number[]> = {}
  const rewardHistory: number[] = []
  const episodes = 64
  const alpha = 0.24
  const gamma = 0.92

  for (let episode = 0; episode < episodes; episode += 1) {
    const epsilon = 0.22 * (1 - episode / episodes) + 0.04
    let episodeReward = 0

    for (let slot = 0; slot < available.length - 1; slot += 1) {
      const occupancy = CAPACITY - available[slot]
      const nextOccupancy = CAPACITY - available[slot + 1]
      const state = encodeState(slot, occupancy, scenario)
      const nextState = encodeState(slot + 1, nextOccupancy, scenario)

      if (!qTable[state]) qTable[state] = [0, 0, 0, 0]
      if (!qTable[nextState]) qTable[nextState] = [0, 0, 0, 0]

      const shouldExplore = hash(episode * 1000 + slot) < epsilon
      const action = shouldExplore
        ? Math.floor(hash(episode * 7919 + slot * 13) * POLICY_ACTIONS.length)
        : qTable[state].indexOf(Math.max(...qTable[state]))

      const reward = computeReward(occupancy, nextOccupancy, action)
      const nextBest = Math.max(...qTable[nextState])
      qTable[state][action] +=
        alpha * (reward + gamma * nextBest - qTable[state][action])
      episodeReward += reward
    }

    rewardHistory.push(episodeReward / (available.length - 1))
  }

  return {
    qTable,
    rewardHistory,
    episodes,
    states: Object.keys(qTable).length,
  }
}

export function recommendPolicy(
  result: QLearningResult,
  slot: number,
  available: number,
  scenario: Scenario,
): PolicyRecommendation {
  const occupancy = CAPACITY - available
  const stateKey = encodeState(slot, occupancy, scenario)
  const qValues = result.qTable[stateKey] ?? [0, 0, 0, 0]
  const sorted = [...qValues].sort((a, b) => b - a)
  const actionId = qValues.indexOf(sorted[0])
  const margin = sorted[0] - sorted[1]
  const confidence = clamp(0.56 + margin * 0.42, 0.56, 0.96)

  return {
    action: POLICY_ACTIONS[actionId],
    confidence,
    qValues,
    stateKey,
  }
}

export function getActionImpact(actionId: number, load: number) {
  const searchReduction = Math.round((1 - actionSearchFactor[actionId]) * 46)
  const congestionReduction = Math.round(
    (1 - actionCongestionFactor[actionId]) * 38 * clamp(load, 0.35, 1),
  )
  return { searchReduction, congestionReduction }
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
  recommendedSpotId: number,
): SpotState[] {
  const occupiedRatio = clamp(1 - available / CAPACITY, 0, 1)
  const occupiedCount = Math.round(occupiedRatio * spots.length)
  const ordered = [...spots].sort(
    (a, b) => hash(a.id * 31 + slot * 7) - hash(b.id * 31 + slot * 7),
  )
  const occupied = new Set(ordered.slice(0, occupiedCount).map((spot) => spot.id))

  return spots.map((spot) => {
    if (spot.id === recommendedSpotId) return 'recommended'
    return occupied.has(spot.id) ? 'occupied' : 'available'
  })
}

export function chooseRecommendedSpot(
  spots: ParkingSpot[],
  states: SpotState[],
  actionId: number,
): number {
  const candidates = spots.filter((spot) => states[spot.id] === 'available')
  const targetRow = actionId === 1 ? 0 : actionId === 2 ? 5 : 3
  candidates.sort((a, b) => {
    const scoreA = Math.abs(a.row - targetRow) * 2 + Math.abs(a.col - 5.5)
    const scoreB = Math.abs(b.row - targetRow) * 2 + Math.abs(b.col - 5.5)
    return scoreA - scoreB
  })
  return candidates[0]?.id ?? spots[0].id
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
