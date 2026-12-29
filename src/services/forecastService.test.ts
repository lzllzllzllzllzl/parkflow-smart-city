import { describe, expect, it } from 'vitest'
import { runInference } from '../lib/sae'
import { assetFetcher } from '../test/assetFetcher'
import { StaticHistoricalRepository } from './dataService'
import { ForecastService } from './forecastService'

async function createService() {
  const repository = new StaticHistoricalRepository('', assetFetcher())
  const assets = await repository.load()
  return { repository, assets, service: new ForecastService(repository) }
}

describe('ForecastService', () => {
  it('matches the existing SAE-CRB inference and returns a stable golden sample', async () => {
    const { assets, service } = await createService()
    const forecast = await service.forecast({
      originTime: '2017-06-26T12:00:00',
      horizonMinutes: 60,
      model: 'sae',
    })
    const direct = runInference(
      assets.series,
      assets.modelDoc,
      '2017-06-26T12:00:00',
      4,
      'sae',
    )

    expect(direct).not.toBeNull()
    expect(forecast.occupancyRatio).toBeCloseTo(direct!.prediction, 12)
    expect(forecast.intervals.level90.upper).toBeCloseTo(direct!.upper90, 12)
    expect(forecast.originObservationId).toBe(
      'observation:P-01:2017-06-26T12:00:00',
    )
    expect(forecast.provenance.sourceKind).toBe('historical_observed')
    expect({
      originTime: forecast.originTime,
      targetTime: forecast.targetTime,
      occupancyRatio: forecast.occupancyRatio,
      availableSpaces: forecast.availableSpaces,
      riskLevel: forecast.riskLevel,
      alert: forecast.alert,
    }).toMatchInlineSnapshot(`
      {
        "alert": true,
        "availableSpaces": 359,
        "occupancyRatio": 0.934663403428528,
        "originTime": "2017-06-26T12:00:00",
        "riskLevel": "alert",
        "targetTime": "2017-06-26T13:00:00",
      }
    `)
  })

  it('rejects unsupported parking lots instead of silently using P-01', async () => {
    const { service } = await createService()
    await expect(
      service.forecast({
        lotId: 'P-02',
        originTime: '2017-06-26T12:00:00',
        horizonMinutes: 60,
      }),
    ).rejects.toThrow(/supports P-01 only/)
  })
})
