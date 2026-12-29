import {
  parseWithSchema,
  forecastResultSchema,
  type ForecastModel,
  type ForecastResult,
} from '../domain/parkflow'
import {
  buildDaySeries,
  runInference,
  type DayPoint,
  type Horizon,
} from '../lib/sae'
import type { ParkingDataRepository } from './dataService'

export const HORIZON_MINUTES = {
  1: 15,
  4: 60,
  8: 120,
  12: 180,
} as const satisfies Record<Horizon, number>

export interface ForecastRequest {
  lotId?: string
  originTime: string
  horizonMinutes: 15 | 60 | 120 | 180
  model?: ForecastModel
}

export class ForecastService {
  constructor(private readonly repository: ParkingDataRepository) {}

  async forecast(request: ForecastRequest): Promise<ForecastResult> {
    const lotId = request.lotId ?? 'P-01'
    if (lotId !== 'P-01') {
      throw new Error(`P0 forecasting supports P-01 only, received ${lotId}`)
    }

    const horizon = this.toHorizon(request.horizonMinutes)
    const model = request.model ?? 'sae'
    const { series, modelDoc } = await this.repository.load()
    const result = runInference(series, modelDoc, request.originTime, horizon, model)
    if (!result) {
      throw new Error(
        `No valid forecast for ${request.originTime}, ${request.horizonMinutes}m, ${model}`,
      )
    }

    const capacity = modelDoc.capacity
    const riskLevel = result.alert
      ? 'alert'
      : result.upper90 >= 0.9
        ? 'watch'
        : 'normal'

    return parseWithSchema(
      forecastResultSchema,
      {
        forecastId: `forecast:${lotId}:${result.originTime}:${request.horizonMinutes}:${model}`,
        lotId,
        originObservationId: `observation:${lotId}:${result.originTime}`,
        originTime: result.originTime,
        targetTime: result.targetTime,
        horizonMinutes: request.horizonMinutes,
        model,
        occupancyRatio: result.prediction,
        availableSpaces: Math.round((1 - result.prediction) * capacity),
        intervals: {
          level80: { lower: result.lower80, upper: result.upper80 },
          level90: { lower: result.lower90, upper: result.upper90 },
          level95: { lower: result.lower95, upper: result.upper95 },
        },
        riskLevel,
        alert: result.alert,
        threshold: result.threshold,
        provenance: {
          source: 'SAE-CRB historical replay inference',
          sourceKind: 'historical_observed',
          datasetId: 'klcc-2016-2017',
          observedAt: result.originTime,
          qualityFlags: ['historical_replay', 'offline_preprocessed'],
          note: 'Forecast derived from historical artifacts; not a live prediction.',
        },
      },
      'forecast result',
    )
  }

  async getDaySeries(
    date: string,
    horizonMinutes: 15 | 60 | 120 | 180,
    model: ForecastModel = 'sae',
  ): Promise<DayPoint[]> {
    const { series, modelDoc } = await this.repository.load()
    return buildDaySeries(series, modelDoc, date, this.toHorizon(horizonMinutes), model)
  }

  private toHorizon(minutes: 15 | 60 | 120 | 180): Horizon {
    switch (minutes) {
      case 15:
        return 1
      case 60:
        return 4
      case 120:
        return 8
      case 180:
        return 12
      default:
        throw new Error(`Unsupported forecast horizon: ${minutes}`)
    }
  }
}
