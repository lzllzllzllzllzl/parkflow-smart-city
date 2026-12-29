import { DECISION_ACTIONS, type DecisionAction } from '../domain/parkflow'
import {
  ParkingEnvironment,
  splitDemandEpisodes,
  type DemandPoint,
} from '../services/parkingEnvironment'
import type { PolicyContext, ParkingPolicy } from './types'

export interface QLearningModel {
  qTable: Record<string, number[]>
  rewardHistory: number[]
  episodes: number
  states: number
}

export interface QLearningConfig {
  episodes?: number
  alpha?: number
  gamma?: number
  epsilonStart?: number
  epsilonEnd?: number
  seed?: number
}

const hash = (value: number) => {
  const raw = Math.sin(value * 12.9898 + 78.233) * 43758.5453
  return raw - Math.floor(raw)
}

export function encodeQLearningState(context: PolicyContext): string {
  const timeBin = context.timestamp
    ? Math.floor(Number(context.timestamp.slice(11, 13)) / 2)
    : Math.min(11, Math.floor((context.step / Math.max(1, context.totalSteps)) * 12))
  const occupancyBin = Math.min(4, Math.floor(context.p01Occupancy * 5))
  const forecastBin = Math.min(4, Math.floor(context.forecastOccupancy * 5))
  const queueBin = Math.min(2, Math.floor(context.queue / 6))
  return `${timeBin}:${occupancyBin}:${forecastBin}:${queueBin}`
}

export function trainQLearning(
  demand: DemandPoint[],
  config: QLearningConfig = {},
): QLearningModel {
  if (!demand.length) throw new Error('Q-learning requires demand points')
  const episodes = config.episodes ?? 64
  const alpha = config.alpha ?? 0.24
  const gamma = config.gamma ?? 0.92
  const epsilonStart = config.epsilonStart ?? 0.22
  const epsilonEnd = config.epsilonEnd ?? 0.04
  const seed = config.seed ?? 20261229
  const qTable: Record<string, number[]> = {}
  const rewardHistory: number[] = []
  const replaySegments = splitDemandEpisodes(demand)

  for (let episode = 0; episode < episodes; episode += 1) {
    const epsilon = epsilonStart * (1 - episode / episodes) + epsilonEnd
    let episodeReward = 0
    let steps = 0

    for (const segment of replaySegments) {
      const environment = new ParkingEnvironment(segment)
      for (let step = 0; step < segment.length; step += 1) {
        const stateKey = encodeQLearningState(environment.getPolicyContext())
        const values = qTable[stateKey] ??= DECISION_ACTIONS.map(() => 0)

        const shouldExplore = hash(seed + episode * 1000 + steps) < epsilon
        const actionIndex = shouldExplore
          ? Math.floor(hash(seed + episode * 7919 + steps * 13) * DECISION_ACTIONS.length)
          : values.indexOf(Math.max(...values))
        const result = environment.step(DECISION_ACTIONS[actionIndex])

        let nextBest = 0
        if (!result.done) {
          const nextKey = encodeQLearningState(environment.getPolicyContext())
          nextBest = Math.max(...(qTable[nextKey] ?? [0]))
        }
        values[actionIndex] += alpha * (result.reward + gamma * nextBest - values[actionIndex])

        episodeReward += result.reward
        steps += 1
      }
    }

    rewardHistory.push(episodeReward / Math.max(1, steps))
  }

  return {
    qTable,
    rewardHistory,
    episodes,
    states: Object.keys(qTable).length,
  }
}

export class QLearningPolicy implements ParkingPolicy {
  readonly id = 'q-learning-restored-v1'

  constructor(private readonly model: QLearningModel) {}

  chooseAction(context: PolicyContext): DecisionAction {
    const values = this.model.qTable[encodeQLearningState(context)]
    if (!values || values.every((value) => value === 0)) return 'maintain'
    return DECISION_ACTIONS[values.indexOf(Math.max(...values))]
  }
}
