import { describe, expect, it } from 'vitest'
import { decisionContextSchema } from '../domain/parkflow'
import { assetFetcher } from '../test/assetFetcher'
import { StaticHistoricalRepository } from './dataService'
import { ThresholdDecisionPolicy } from './decisionService'
import { ForecastService } from './forecastService'
import { applyDecision } from './twinSimulator'

describe('ParkFlow P0 closed-loop pipeline', () => {
  it('runs historical state → forecast → decision → execution → feedback', async () => {
    const repository = new StaticHistoricalRepository('', assetFetcher())
    await repository.load()
    const forecastService = new ForecastService(repository)
    const policy = new ThresholdDecisionPolicy(() => '2017-06-26T16:31:00Z')
    const originTime = '2017-06-26T16:30:00'

    const state = repository.getNetworkState(originTime, 'clear')
    const forecast = await forecastService.forecast({
      originTime,
      horizonMinutes: 60,
      model: 'sae',
    })
    const decision = policy.decide(
      decisionContextSchema.parse({ state, forecast }),
    )
    const { frame, feedback } = applyDecision(
      { state, slot: 66, decision },
      () => '2017-06-26T16:31:00Z',
    )

    expect(decision.action).toBe('recommend_overflow')
    expect(decision.basedOnForecastId).toBe(forecast.forecastId)
    expect(feedback.status).toBe('executed')
    expect(feedback.metrics.divertedVehicles).toBeGreaterThan(0)
    expect(frame.observed.lots.find((lot) => lot.lotId === 'P-01')?.available).toBe(0)
    expect(
      frame.projected.lots.find((lot) => lot.lotId === 'P-01')?.available,
    ).toBeGreaterThan(0)
    expect(
      frame.projected.lots.find((lot) => lot.lotId === 'P-02')?.available,
    ).toBeLessThan(state.lots.find((lot) => lot.lotId === 'P-02')!.available)
    expect(frame.execution?.sourceKind).toBe('simulated')
  })
})
