import type { DecisionAction } from '../domain/parkflow'

export interface PolicyContext {
  step: number
  totalSteps: number
  timestamp?: string
  p01Occupancy: number
  p02Occupancy: number
  p03Occupancy: number
  forecastOccupancy: number
  originOccupancy?: number
  predictedNextOccupancy?: number
  queue: number
}

export interface ParkingPolicy {
  readonly id: string
  chooseAction(context: PolicyContext): DecisionAction
}
