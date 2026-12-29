import { describe, expect, it } from 'vitest'
import {
  decisionContextSchema,
  type ForecastResult,
} from '../domain/parkflow'
import { testForecast, testNetworkState } from '../test/parkflowFixtures'
import { ThresholdDecisionPolicy } from './decisionService'

const policy = new ThresholdDecisionPolicy(() => '2017-06-26T12:00:00Z')

function contextFor(forecast: ForecastResult) {
  return decisionContextSchema.parse({ state: testNetworkState, forecast })
}

describe('ThresholdDecisionPolicy', () => {
  it('turns an alert forecast into an overflow command referencing that forecast', () => {
    const command = policy.decide(contextFor(testForecast))

    expect(command.action).toBe('recommend_overflow')
    expect(command.targetLotIds).toEqual(['P-02'])
    expect(command.basedOnForecastId).toBe(testForecast.forecastId)
    expect(command.parameters.divertedVehicles).toBeGreaterThan(0)
    expect(command.parameters.routeTargetLotId).toBe('P-02')
  })

  it('uses the continuous forecast to size the diversion', () => {
    const low = policy.decide(
      contextFor({ ...testForecast, occupancyRatio: 0.87, availableSpaces: 715 }),
    )
    const high = policy.decide(
      contextFor({ ...testForecast, occupancyRatio: 0.9, availableSpaces: 550 }),
    )

    expect(high.parameters.divertedVehicles).toBeGreaterThan(
      low.parameters.divertedVehicles ?? 0,
    )
    expect(high.parameters.divertedVehicles).toBeLessThanOrEqual(240)
  })

  it('sizes diversion from the forecast alert threshold instead of a hard-coded 90%', () => {
    const command = policy.decide(
      contextFor({
        ...testForecast,
        occupancyRatio: 0.895,
        availableSpaces: 578,
        threshold: 0.87,
        riskLevel: 'alert',
        alert: true,
      }),
    )

    expect(command.parameters.divertedVehicles).toBe(Math.ceil((0.895 - 0.87) * 5500))
    expect(command.reason).toContain('87.0%')
  })

  it('caps the requested diversion by P-02 available capacity', () => {
    const state = structuredClone(testNetworkState)
    const north = state.lots.find((lot) => lot.lotId === 'P-02')!
    north.available = 50
    north.occupied = north.capacity - 50
    north.occupancyRatio = north.occupied / north.capacity
    const command = policy.decide(
      decisionContextSchema.parse({
        state,
        forecast: { ...testForecast, occupancyRatio: 0.95, threshold: 0.87 },
      }),
    )

    expect(command.parameters.divertedVehicles).toBe(50)
  })

  it('turns a watch forecast into a reservation command', () => {
    const command = policy.decide(
      contextFor({
        ...testForecast,
        occupancyRatio: 0.88,
        availableSpaces: 660,
        intervals: {
          ...testForecast.intervals,
          level90: { lower: 0.82, upper: 0.93 },
        },
        riskLevel: 'watch',
        alert: false,
      }),
    )

    expect(command.action).toBe('reserve_near_entrance')
    expect(command.parameters.reservedSpotCount).toBe(6)
  })

  it('keeps normal operation unchanged', () => {
    const command = policy.decide(
      contextFor({
        ...testForecast,
        occupancyRatio: 0.7,
        availableSpaces: 1650,
        intervals: {
          ...testForecast.intervals,
          level90: { lower: 0.62, upper: 0.8 },
        },
        riskLevel: 'normal',
        alert: false,
      }),
    )

    expect(command.action).toBe('maintain')
    expect(command.targetLotIds).toEqual(['P-01'])
  })
})
