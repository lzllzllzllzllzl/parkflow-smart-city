import { describe, expect, it } from 'vitest'
import { assetFetcher } from '../test/assetFetcher'
import { StaticHistoricalRepository } from './dataService'
import { ForecastService } from './forecastService'
import { compareStrategies, demandFromDayPoints } from './strategyEvaluation'

async function loadDemand(dates: string | string[]) {
  const repository = new StaticHistoricalRepository('', assetFetcher())
  await repository.load()
  const service = new ForecastService(repository)
  const selectedDates = Array.isArray(dates) ? dates : [dates]
  const points = (
    await Promise.all(selectedDates.map((date) => service.getDaySeries(date, 60, 'sae')))
  ).flat()
  return demandFromDayPoints(points)
}

describe('Historical strategy evaluation', () => {
  it('compares restored Q-learning against rules on a held-out replay day', async () => {
    const training = await loadDemand(['2017-03-02', '2017-03-04', '2017-03-05'])
    const evaluation = await loadDemand('2017-06-03')
    const comparison = compareStrategies(training, evaluation, { episodes: 64, seed: 20261229 })

    expect(training.length).toBeGreaterThan(80)
    expect(evaluation.length).toBeGreaterThan(80)
    expect(comparison.results).toHaveLength(3)
    expect(comparison.training.secondHalfReward).toBeGreaterThan(0)
    expect(comparison.results.every((result) => Number.isFinite(result.compositeScore))).toBe(true)
    expect(comparison.recommendedPolicyId).toBe('threshold-rule-v1')
  })
})
