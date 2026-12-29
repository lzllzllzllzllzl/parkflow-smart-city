import { DECISION_ACTIONS, type DecisionAction } from '../domain/parkflow'
import { parseNaiveTimestamp, SLOT_MS, type DayPoint } from '../lib/sae'
import {
  ENVIRONMENT_CAPACITY,
  ParkingEnvironment,
  splitDemandEpisodes,
  type DemandPoint,
  type ParkingEnvironmentState,
} from './parkingEnvironment'
import {
  QLearningPolicy,
  trainQLearning,
  type QLearningConfig,
  type QLearningModel,
} from '../policies/qLearning'
import type { ParkingPolicy, PolicyContext } from '../policies/types'

export class RulePolicy implements ParkingPolicy {
  readonly id = 'threshold-rule-v1'

  chooseAction(context: PolicyContext): DecisionAction {
    if (context.forecastOccupancy >= 0.86 || context.p01Occupancy >= 0.9) {
      return 'recommend_overflow'
    }
    if (context.forecastOccupancy >= 0.8 || context.queue >= 6) {
      return 'reserve_near_entrance'
    }
    return 'maintain'
  }
}

export class GreedyOptimizerPolicy implements ParkingPolicy {
  readonly id = 'one-step-optimizer-v1'

  chooseAction(context: PolicyContext): DecisionAction {
    const estimate: DemandPoint = {
      timestamp: context.timestamp ?? '',
      originOccupancy: context.originOccupancy ?? context.p01Occupancy,
      actualOccupancy: null,
      forecastOccupancy: context.forecastOccupancy,
      predictedNextOccupancy: context.predictedNextOccupancy,
    }
    const initialState = {
      p01Occupied: Math.round(context.p01Occupancy * ENVIRONMENT_CAPACITY['P-01']),
      p02Occupied: Math.round(context.p02Occupancy * ENVIRONMENT_CAPACITY['P-02']),
      p03Occupied: Math.round(context.p03Occupancy * ENVIRONMENT_CAPACITY['P-03']),
      queue: context.queue,
    }
    let bestAction: DecisionAction = 'maintain'
    let bestReward = Number.NEGATIVE_INFINITY

    for (const action of DECISION_ACTIONS) {
      const environment = new ParkingEnvironment([estimate], initialState)
      const result = environment.step(action)
      if (result.reward > bestReward) {
        bestReward = result.reward
        bestAction = action
      }
    }

    return bestAction
  }
}

export interface StrategyMetrics {
  policyId: string
  avgWait: number
  avgQueue: number
  avgUtilization: number
  totalDistance: number
  totalCost: number
  divertedVehicles: number
  overflowVehicles: number
  servedVehicles: number
  actionCounts: Record<DecisionAction, number>
  compositeScore: number
}

export interface StrategyComparison {
  training: {
    episodes: number
    states: number
    averageReward: number
    firstHalfReward: number
    secondHalfReward: number
  }
  results: StrategyMetrics[]
  evaluationSteps: number
  recommendedPolicyId: string
  qLearningModel: QLearningModel
}

export function evaluateStrategy(
  policy: ParkingPolicy,
  demand: DemandPoint[],
): StrategyMetrics {
  if (!demand.length) throw new Error('Strategy evaluation requires demand points')
  let totalWait = 0
  let totalQueue = 0
  let utilization = 0
  let totalDistance = 0
  let totalCost = 0
  let divertedVehicles = 0
  let overflowVehicles = 0
  let servedVehicles = 0
  const actionCounts: Record<DecisionAction, number> = {
    maintain: 0,
    divert_north: 0,
    recommend_overflow: 0,
    reserve_near_entrance: 0,
  }

  for (const episode of splitDemandEpisodes(demand)) {
    const environment = new ParkingEnvironment(episode)
    for (let step = 0; step < episode.length; step += 1) {
      const action = policy.chooseAction(environment.getPolicyContext())
      const result = environment.step(action)
      actionCounts[action] += 1
      totalQueue += result.metrics.queue
      divertedVehicles += result.metrics.divertedVehicles
      utilization += result.metrics.utilization
    }
    const state = environment.getState()
    totalWait += state.totalWait
    totalDistance += state.totalDistance
    totalCost += state.totalCost
    overflowVehicles += state.overflowVehicles
    servedVehicles += state.servedVehicles
  }

  const avgWait = totalWait / demand.length
  const avgUtilization = utilization / demand.length
  const compositeScore =
    avgWait * 0.35 +
    overflowVehicles * 0.25 +
    totalDistance * 0.1 +
    totalCost * 0.1 +
    Math.abs(avgUtilization - 0.85) * 10

  return {
    policyId: policy.id,
    avgWait,
    avgQueue: totalQueue / demand.length,
    avgUtilization,
    totalDistance,
    totalCost,
    divertedVehicles,
    overflowVehicles,
    servedVehicles,
    actionCounts,
    compositeScore,
  }
}

export function compareStrategies(
  trainingDemand: DemandPoint[],
  evaluationDemand: DemandPoint[],
  qConfig: QLearningConfig = {},
): StrategyComparison {
  const qLearningModel = trainQLearning(trainingDemand, qConfig)
  const policies: ParkingPolicy[] = [
    new RulePolicy(),
    new QLearningPolicy(qLearningModel),
    new GreedyOptimizerPolicy(),
  ]
  const results = policies.map((policy) => evaluateStrategy(policy, evaluationDemand))
  const recommended = results.reduce((best, result) =>
    result.compositeScore < best.compositeScore ? result : best,
  )

  const midpoint = Math.floor(qLearningModel.rewardHistory.length / 2)
  const firstHalf = qLearningModel.rewardHistory.slice(0, midpoint)
  const secondHalf = qLearningModel.rewardHistory.slice(midpoint)

  return {
    training: {
      episodes: qLearningModel.episodes,
      states: qLearningModel.states,
      averageReward: average(qLearningModel.rewardHistory),
      firstHalfReward: average(firstHalf),
      secondHalfReward: average(secondHalf),
    },
    results,
    evaluationSteps: evaluationDemand.length,
    recommendedPolicyId: recommended.policyId,
    qLearningModel,
  }
}

function average(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

export function demandFromDayPoints(
  points: readonly Pick<DayPoint, 'originTime' | 'targetTime' | 'originOccupancy' | 'nextSlotOccupancy' | 'prediction'>[],
): DemandPoint[] {
  const demand: DemandPoint[] = []
  for (const point of points) {
    if (point.nextSlotOccupancy === null) continue
    const horizonSlots = (parseNaiveTimestamp(point.targetTime) - parseNaiveTimestamp(point.originTime)) / SLOT_MS
    demand.push({
      timestamp: point.originTime,
      originOccupancy: point.originOccupancy,
      actualOccupancy: point.nextSlotOccupancy,
      forecastOccupancy: point.prediction,
      predictedNextOccupancy: point.originOccupancy + (point.prediction - point.originOccupancy) / horizonSlots,
    })
  }
  return demand
}

export function cloneEnvironmentState(state: ParkingEnvironmentState): ParkingEnvironmentState {
  return { ...state }
}
