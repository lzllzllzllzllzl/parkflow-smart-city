import { describe, expect, it } from 'vitest'
import { encodeQLearningState, QLearningPolicy, trainQLearning } from '../policies/qLearning'
import { ParkingEnvironment, type DemandPoint } from './parkingEnvironment'
import {
  compareStrategies,
  demandFromDayPoints,
  evaluateStrategy,
  GreedyOptimizerPolicy,
  RulePolicy,
} from './strategyEvaluation'

function makeDemand(): DemandPoint[] {
  return Array.from({ length: 96 }, (_, index) => {
    const occupancy = Math.min(0.98, 0.55 + 0.35 * Math.sin(((index - 20) / 96) * Math.PI * 2))
    return {
      timestamp: `2017-06-26T${String(Math.floor(index / 4)).padStart(2, '0')}:${String((index % 4) * 15).padStart(2, '0')}:00`,
      actualOccupancy: index > 70 ? 0.98 : occupancy,
      forecastOccupancy: occupancy,
    }
  })
}

describe('Parking environment and restored Q-learning', () => {
  it('diverts arrivals up to north lot capacity and preserves the result on the next step', () => {
    const demand: DemandPoint[] = [
      { timestamp: '2017-06-26T17:45:00', originOccupancy: 0.9, actualOccupancy: 0.98, forecastOccupancy: 0.98 },
      { timestamp: '2017-06-26T18:00:00', originOccupancy: 0.98, actualOccupancy: 0.98, forecastOccupancy: 0.98 },
    ]
    const maintain = new ParkingEnvironment(demand, { p02Occupied: 4100 })
    const overflow = new ParkingEnvironment(demand, { p02Occupied: 4100 })

    const maintainResult = maintain.step('maintain')
    const overflowResult = overflow.step('recommend_overflow')

    expect(maintainResult.state).toMatchObject({ p01Occupied: 5390, p02Occupied: 4100 })
    expect(overflowResult.metrics).toMatchObject({ arrivals: 440, divertedVehicles: 100 })
    expect(overflowResult.state).toMatchObject({ p01Occupied: 5290, p02Occupied: 4200, servedVehicles: 440 })

    const next = overflow.step('maintain')
    expect(next.metrics).toMatchObject({ arrivals: 0, departures: 0 })
    expect(next.state).toMatchObject({ p01Occupied: 5290, p02Occupied: 4200, servedVehicles: 440 })
  })

  it('subtracts departures when realized occupancy falls', () => {
    const demand: DemandPoint[] = [
      { timestamp: '2017-06-26T12:00:00', actualOccupancy: 0.8, forecastOccupancy: 0.8 },
      { timestamp: '2017-06-26T12:15:00', actualOccupancy: 0.7, forecastOccupancy: 0.7 },
    ]
    const environment = new ParkingEnvironment(demand, {
      step: 0,
      p01Occupied: 4400,
      p02Occupied: 1000,
    })

    expect(environment.step('maintain').state.p01Occupied).toBe(4400)
    const result = environment.step('maintain')

    expect(result.state.p01Occupied).toBe(3850)
    expect(result.state.servedVehicles).toBe(550)
    expect(result.metrics.arrivals).toBe(0)
    expect(result.metrics.departures).toBe(550)
    expect(result.metrics.utilization).toBeCloseTo(0.7)
  })

  it('builds a 15-minute transition while keeping the selected forecast horizon', () => {
    const observation = {
      originTime: '2017-06-26T12:00:00',
      targetTime: '2017-06-26T13:00:00',
      originOccupancy: 0.8,
      nextSlotOccupancy: 0.83,
      prediction: 0.96,
    }
    const demand = demandFromDayPoints([observation, { ...observation, nextSlotOccupancy: null }])

    expect(demand).toHaveLength(1)
    expect(demand[0]).toMatchObject({ originOccupancy: 0.8, actualOccupancy: 0.83, forecastOccupancy: 0.96 })
    expect(demand[0].predictedNextOccupancy).toBeCloseTo(0.84)
  })

  it('keeps the one-step decision independent of the occupancy realized later', () => {
    const forecast = {
      timestamp: '2017-06-26T12:00:00',
      originOccupancy: 0.83,
      forecastOccupancy: 0.95,
      predictedNextOccupancy: 0.95,
    }
    const lowDemand = new ParkingEnvironment([{ ...forecast, actualOccupancy: 0.75 }])
    const highDemand = new ParkingEnvironment([{ ...forecast, actualOccupancy: 0.98 }])
    const greedy = new GreedyOptimizerPolicy()
    const action = greedy.chooseAction(lowDemand.getPolicyContext())

    expect(highDemand.getPolicyContext()).toEqual(lowDemand.getPolicyContext())
    expect(action).toBe('recommend_overflow')
    expect(greedy.chooseAction(highDemand.getPolicyContext())).toBe(action)
    expect(lowDemand.step(action).metrics.divertedVehicles).toBe(0)
    expect(highDemand.step(action).metrics.divertedVehicles).toBeGreaterThan(0)
  })

  it('restarts simulated occupancy after a gap in the replay', () => {
    const demand: DemandPoint[] = [
      { timestamp: '2017-06-26T12:00:00', originOccupancy: 0.9, actualOccupancy: 0.98, forecastOccupancy: 0.98 },
      { timestamp: '2017-06-26T12:15:00', originOccupancy: 0.98, actualOccupancy: 0.98, forecastOccupancy: 0.98 },
      { timestamp: '2017-06-26T13:00:00', originOccupancy: 0.8, actualOccupancy: 0.8, forecastOccupancy: 0.8 },
    ]
    const decisionOccupancies: number[] = []
    const metrics = evaluateStrategy({
      id: 'observe-replay',
      chooseAction(context) {
        decisionOccupancies.push(context.p01Occupancy)
        return 'recommend_overflow'
      },
    }, demand)

    expect(decisionOccupancies).toEqual([0.9, 0.9, 0.8])
    expect(metrics.actionCounts).toEqual({
      maintain: 0,
      divert_north: 0,
      recommend_overflow: 3,
      reserve_near_entrance: 0,
    })
    expect(metrics.divertedVehicles).toBe(440)
    expect(metrics.avgQueue).toBe(9)
  })

  it('includes forecast pressure in the Q-learning state', () => {
    const base = {
      step: 48,
      totalSteps: 96,
      p01Occupancy: 0.8,
      p02Occupancy: 0.5,
      p03Occupancy: 0.5,
      queue: 2,
    }
    expect(encodeQLearningState({ ...base, forecastOccupancy: 0.7 })).not.toBe(
      encodeQLearningState({ ...base, forecastOccupancy: 0.95 }),
    )
  })

  it('trains a non-empty Q-table and produces a policy', () => {
    const demand = makeDemand()
    const model = trainQLearning(demand, { episodes: 12, seed: 7 })
    const policy = new QLearningPolicy(model)

    expect(model.rewardHistory).toHaveLength(12)
    expect(model.states).toBeGreaterThan(0)
    expect(model.rewardHistory.every(Number.isFinite)).toBe(true)
    expect(['maintain', 'divert_north', 'recommend_overflow', 'reserve_near_entrance']).toContain(
      policy.chooseAction({
        step: 48,
        totalSteps: 96,
        p01Occupancy: 0.8,
        p02Occupancy: 0.5,
        p03Occupancy: 0.5,
        forecastOccupancy: 0.9,
        queue: 4,
      }),
    )
  })

  it('compares rule, Q-learning, and one-step optimization policies', () => {
    const demand: DemandPoint[] =
      Array.from({ length: 96 }, (_, index) => ({
        timestamp: `2017-06-26T${String(Math.floor(index / 4)).padStart(2, '0')}:${String((index % 4) * 15).padStart(2, '0')}:00`,
        actualOccupancy: Math.min(0.98, 0.55 + index * 0.004),
        forecastOccupancy: Math.min(0.98, 0.55 + index * 0.004),
      }))
    const comparison = compareStrategies(demand, demand, { episodes: 8, seed: 11 })
    const rule = evaluateStrategy(new RulePolicy(), demand)

    expect(comparison.results).toHaveLength(3)
    expect(comparison.results.map((result) => result.policyId)).toEqual(
      expect.arrayContaining(['threshold-rule-v1', 'q-learning-restored-v1', 'one-step-optimizer-v1']),
    )
    expect(comparison.training.episodes).toBe(8)
    expect(comparison.evaluationSteps).toBe(demand.length)
    expect(rule.compositeScore).toBeGreaterThanOrEqual(0)
    const bestScore = Math.min(...comparison.results.map((result) => result.compositeScore))
    expect(comparison.results.find((result) => result.compositeScore === bestScore)?.policyId).toBe(
      comparison.recommendedPolicyId,
    )
  })
})
