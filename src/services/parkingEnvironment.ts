import type { DecisionAction } from '../domain/parkflow'
import { parseNaiveTimestamp, SLOT_MS } from '../lib/sae'
import type { PolicyContext } from '../policies/types'

export const ENVIRONMENT_CAPACITY = {
  'P-01': 5500,
  'P-02': 4200,
  'P-03': 3600,
} as const

export interface DemandPoint {
  timestamp: string
  originOccupancy?: number
  actualOccupancy: number | null
  forecastOccupancy: number
  predictedNextOccupancy?: number
}

export interface ParkingEnvironmentState {
  step: number
  p01Occupied: number
  p02Occupied: number
  p03Occupied: number
  queue: number
  totalWait: number
  totalDistance: number
  totalCost: number
  overflowVehicles: number
  servedVehicles: number
}

export interface EnvironmentStepMetrics {
  arrivals: number
  departures: number
  divertedVehicles: number
  queue: number
  wait: number
  distance: number
  cost: number
  overflowVehicles: number
  utilization: number
}

export interface EnvironmentStepResult {
  state: ParkingEnvironmentState
  reward: number
  metrics: EnvironmentStepMetrics
  done: boolean
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const realizedOccupancy = (point: DemandPoint) =>
  point.actualOccupancy ?? point.predictedNextOccupancy ?? point.forecastOccupancy

export function splitDemandEpisodes(demand: DemandPoint[]): DemandPoint[][] {
  const episodes: DemandPoint[][] = []
  let previousTime = Number.NaN
  let previousDate = ''

  for (const point of demand) {
    const time = parseNaiveTimestamp(point.timestamp)
    const date = point.timestamp.slice(0, 10)
    if (date !== previousDate || time - previousTime !== SLOT_MS) episodes.push([])
    episodes[episodes.length - 1].push(point)
    previousTime = time
    previousDate = date
  }

  return episodes
}

export class ParkingEnvironment {
  private state: ParkingEnvironmentState
  private readonly initialState: ParkingEnvironmentState

  constructor(
    private readonly demand: DemandPoint[],
    initialState?: Partial<ParkingEnvironmentState>,
  ) {
    if (!demand.length) throw new Error('Parking environment requires demand points')
    const initialOccupancy = demand[0].originOccupancy ?? realizedOccupancy(demand[0])
    this.initialState = {
      step: 0,
      p01Occupied: Math.round(initialOccupancy * ENVIRONMENT_CAPACITY['P-01']),
      p02Occupied: Math.round(initialOccupancy * ENVIRONMENT_CAPACITY['P-02'] * 0.5),
      p03Occupied: Math.round(initialOccupancy * ENVIRONMENT_CAPACITY['P-03'] * 0.5),
      queue: 0,
      totalWait: 0,
      totalDistance: 0,
      totalCost: 0,
      overflowVehicles: 0,
      servedVehicles: 0,
      ...initialState,
    }
    this.state = { ...this.initialState }
  }

  reset(): ParkingEnvironmentState {
    this.state = { ...this.initialState }
    return this.getState()
  }

  getState(): ParkingEnvironmentState {
    return { ...this.state }
  }

  private originOccupancy(point: DemandPoint): number {
    if (point.originOccupancy !== undefined) return point.originOccupancy
    const previous = this.demand[this.state.step - 1]
    return previous
      ? realizedOccupancy(previous)
      : this.initialState.p01Occupied / ENVIRONMENT_CAPACITY['P-01']
  }

  getPolicyContext(): PolicyContext {
    const point = this.demand[this.state.step]
    return {
      step: this.state.step,
      totalSteps: this.demand.length,
      timestamp: point.timestamp,
      p01Occupancy: this.state.p01Occupied / ENVIRONMENT_CAPACITY['P-01'],
      p02Occupancy: this.state.p02Occupied / ENVIRONMENT_CAPACITY['P-02'],
      p03Occupancy: this.state.p03Occupied / ENVIRONMENT_CAPACITY['P-03'],
      forecastOccupancy: point.forecastOccupancy,
      originOccupancy: this.originOccupancy(point),
      predictedNextOccupancy: point.predictedNextOccupancy ?? point.forecastOccupancy,
      queue: this.state.queue,
    }
  }

  step(action: DecisionAction): EnvironmentStepResult {
    const point = this.demand[this.state.step]
    // Replay the same net demand for every policy, even after their simulated occupancy diverges.
    const netChange = Math.round(realizedOccupancy(point) * ENVIRONMENT_CAPACITY['P-01']) -
      Math.round(this.originOccupancy(point) * ENVIRONMENT_CAPACITY['P-01'])
    const arrivals = Math.max(0, netChange)
    const departures = Math.min(this.state.p01Occupied, Math.max(0, -netChange))
    const projectedOccupied = this.state.p01Occupied - departures + arrivals
    const baseQueue = Math.round(
      arrivals * 0.05 + (this.state.p01Occupied / ENVIRONMENT_CAPACITY['P-01']) * 8,
    )

    let divertedVehicles = 0
    let queueFactor = 1
    let waitFactor = 1
    let distance = 0
    let cost = 0

    if (action === 'divert_north') {
      queueFactor = 0.62
      waitFactor = 0.9
      distance = 0.3
      cost = 0.02
    } else if (action === 'recommend_overflow') {
      const overflow = Math.max(0, projectedOccupied - Math.round(ENVIRONMENT_CAPACITY['P-01'] * 0.9))
      divertedVehicles = Math.min(
        arrivals,
        overflow,
        ENVIRONMENT_CAPACITY['P-02'] - this.state.p02Occupied,
      )
      queueFactor = divertedVehicles > 0 ? 0.55 : 0.9
      waitFactor = divertedVehicles > 0 ? 0.72 : 0.95
      distance = divertedVehicles * 0.01
      cost = divertedVehicles > 0 ? 0.08 : 0.01
    } else if (action === 'reserve_near_entrance') {
      waitFactor = 0.82
      distance = -0.2
      cost = 0.03
    }

    const p01After = clamp(
      projectedOccupied - divertedVehicles,
      0,
      ENVIRONMENT_CAPACITY['P-01'],
    )
    const p02After = clamp(
      this.state.p02Occupied + divertedVehicles,
      0,
      ENVIRONMENT_CAPACITY['P-02'],
    )
    const overflowVehicles = Math.max(0, projectedOccupied - divertedVehicles - ENVIRONMENT_CAPACITY['P-01'])
    const queue = Math.round(baseQueue * queueFactor)
    const wait = queue * 0.4 + arrivals * 0.01 * waitFactor
    const utilization = p01After / ENVIRONMENT_CAPACITY['P-01']
    const servedVehicles = arrivals - overflowVehicles + departures

    this.state = {
      step: this.state.step + 1,
      p01Occupied: p01After,
      p02Occupied: p02After,
      p03Occupied: this.state.p03Occupied,
      queue,
      totalWait: this.state.totalWait + wait,
      totalDistance: this.state.totalDistance + distance,
      totalCost: this.state.totalCost + cost,
      overflowVehicles: this.state.overflowVehicles + overflowVehicles,
      servedVehicles: this.state.servedVehicles + servedVehicles,
    }

    const utilizationBonus = utilization >= 0.75 && utilization <= 0.92 ? 0.15 : 0
    const reward = servedVehicles * 0.05 - wait * 0.2 - overflowVehicles * 0.5 - cost + utilizationBonus

    return {
      state: { ...this.state },
      reward,
      metrics: {
        arrivals,
        departures,
        divertedVehicles,
        queue,
        wait,
        distance,
        cost,
        overflowVehicles,
        utilization,
      },
      done: this.state.step >= this.demand.length,
    }
  }
}
