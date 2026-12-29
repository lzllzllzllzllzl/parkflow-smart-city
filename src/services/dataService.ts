import { z } from 'zod'
import {
  FORECAST_MODELS,
  parseWithSchema,
  parkingNetworkStateSchema,
  type ParkingNetworkState,
  type VisualScenario,
} from '../domain/parkflow'
import {
  indexForTimestamp,
  type EvaluationDocument,
  type OccupancySeries,
  type SaeModelDocument,
} from '../lib/sae'

const tupleSchema = z.tuple([z.number(), z.number()])

const conformalLevelSchema = z.object({
  global: tupleSchema,
  regimes: z.array(tupleSchema).length(3),
  counts: z.array(z.number().int().nonnegative()).length(3),
})

const conformalCalibratorSchema = z.object({
  scaleFloor: z.number().nonnegative(),
  regimeEdges: tupleSchema,
  minRegimeSamples: z.number().int().nonnegative(),
  levels: z.record(z.string(), conformalLevelSchema),
})

const modelArtifactSchema = z
  .object({
    kind: z.string().min(1),
    alertThreshold: z.number().min(0).max(1),
    conformal: conformalCalibratorSchema,
    alpha: z.number().optional(),
    features: z.array(z.string()).optional(),
    intercept: z.number().optional(),
    mean: z.array(z.number()).optional(),
    scale: z.array(z.number()).optional(),
    coef: z.array(z.number()).optional(),
    beta: z.number().optional(),
    ridgeWeight: z.number().min(0).max(1).optional(),
  })
  .passthrough()

const occupancySeriesAssetSchema = z.object({
  schemaVersion: z.number().int(),
  capacity: z.number().positive(),
  slotMinutes: z.number().int().positive(),
  timestampSemantics: z.literal('naive_local'),
  start: z.string().min(1),
  end: z.string().min(1),
  values: z.array(z.number().min(0).max(1).nullable()),
})

const modelDocumentAssetSchema = z
  .object({
    schemaVersion: z.number().int(),
    capacity: z.number().positive(),
    slotMinutes: z.number().int().positive(),
    timestampSemantics: z.literal('naive_local'),
    featureReferenceStart: z.string().min(1),
    featureNames: z.array(z.string().min(1)),
    conformalConfig: z.object({
      levels: z.array(z.number().min(0).max(1)),
      regimeEdges: tupleSchema,
      scaleFloor: z.number().nonnegative(),
      minRegimeSamples: z.number().int().nonnegative(),
    }),
    horizons: z.record(z.string(), z.record(z.string(), modelArtifactSchema)),
    evaluation: z.object({
      trainEnd: z.string(),
      validationEnd: z.string(),
      testEnd: z.string(),
      maseScale: z.number(),
    }),
    source: z.object({
      name: z.string(),
      sha256: z.string(),
      rawRows: z.number().int().nonnegative(),
    }),
  })
  .refine(
    (document) =>
      Object.values(document.horizons).every((horizon) =>
        FORECAST_MODELS.every((model) => Boolean(horizon[model])),
      ),
    { message: 'every horizon must contain all supported model artifacts', path: ['horizons'] },
  )

const evaluationDocumentAssetSchema = z.object({
  schemaVersion: z.number().int(),
  protocol: z.record(z.string(), z.unknown()).optional(),
  dataQuality: z.record(z.string(), z.unknown()),
  metrics: z.array(z.record(z.string(), z.unknown())),
  intervals: z.array(z.record(z.string(), z.unknown())),
  alerts: z.array(z.record(z.string(), z.unknown())),
  ablations: z.array(z.record(z.string(), z.unknown())),
  bootstrap: z.array(z.record(z.string(), z.unknown())),
  evaluationSlices: z.array(z.record(z.string(), z.unknown())).optional(),
  rollingValidation: z.array(z.record(z.string(), z.unknown())).optional(),
  testOrigins: z.record(z.string(), z.array(z.string())),
  testRowsByHorizon: z.record(z.string(), z.number().int().nonnegative()),
  defaultDate: z.string(),
  limitations: z.array(z.string()),
})

export interface ParkingDataAssets {
  series: OccupancySeries
  modelDoc: SaeModelDocument
  evaluation: EvaluationDocument
  lots?: ParkingLotDefinition[]
  meta?: Record<string, unknown>
}

export interface ParkingLotDefinition {
  id: string
  name: string
  capacity: number
  sourceKind: 'historical_observed' | 'simulated'
}

export interface ParkingDataRepository {
  readonly mode?: 'api' | 'static' | 'static_fallback'
  load(): Promise<ParkingDataAssets>
  getLotCatalog(): ParkingLotDefinition[]
  getNetworkState(asOf: string, scenario: VisualScenario): ParkingNetworkState
  getTestDates(): string[]
}

const LOT_CATALOG: ParkingLotDefinition[] = [
  { id: 'P-01', name: 'KLCC MAIN', capacity: 5500, sourceKind: 'historical_observed' },
  { id: 'P-02', name: 'NORTH DECK', capacity: 4200, sourceKind: 'simulated' },
  { id: 'P-03', name: 'SOUTH LOT', capacity: 3600, sourceKind: 'simulated' },
]

export function parseParkingDataAssets(
  series: unknown,
  modelDoc: unknown,
  evaluation: unknown,
  meta?: Record<string, unknown>,
): ParkingDataAssets {
  const parsedSeries = parseWithSchema(
    occupancySeriesAssetSchema,
    series,
    'klcc-occupancy.json',
  )
  const parsedModel = parseWithSchema(
    modelDocumentAssetSchema,
    modelDoc,
    'sae-crb.json',
  )
  const parsedEvaluation = parseWithSchema(
    evaluationDocumentAssetSchema,
    evaluation,
    'klcc-evaluation.json',
  )

  if (parsedSeries.capacity !== parsedModel.capacity) {
    throw new Error('Occupancy and model capacities do not match')
  }
  if (parsedSeries.slotMinutes !== parsedModel.slotMinutes) {
    throw new Error('Occupancy and model slot durations do not match')
  }

  return {
    series: parsedSeries,
    modelDoc: parsedModel as unknown as SaeModelDocument,
    evaluation: parsedEvaluation,
    meta,
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

export class StaticHistoricalRepository implements ParkingDataRepository {
  readonly mode = 'static' as const
  private assets: ParkingDataAssets | null = null
  private loading: Promise<ParkingDataAssets> | null = null

  constructor(
    private readonly baseUrl = '',
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
  ) {}

  async load(): Promise<ParkingDataAssets> {
    if (this.assets) return this.assets
    if (this.loading) return this.loading

    this.loading = Promise.all([
      this.fetchJson('klcc-occupancy.json'),
      this.fetchJson('sae-crb.json'),
      this.fetchJson('klcc-evaluation.json'),
    ])
      .then(([series, modelDoc, evaluation]) => {
        this.assets = parseParkingDataAssets(series, modelDoc, evaluation, {
          source: 'static_json',
        })
        return this.assets
      })
      .catch((error: unknown) => {
        this.loading = null
        throw error
      })

    return this.loading
  }

  static fromAssets(assets: ParkingDataAssets): StaticHistoricalRepository {
    const repository = new StaticHistoricalRepository()
    repository.assets = assets
    return repository
  }

  getLotCatalog(): ParkingLotDefinition[] {
    const lots = this.assets?.lots ?? LOT_CATALOG
    return lots.map((lot) => ({ ...lot }))
  }

  getNetworkState(asOf: string, scenario: VisualScenario): ParkingNetworkState {
    if (!this.assets) {
      throw new Error('Repository must be loaded before reading state')
    }

    const { series } = this.assets
    const originIndex = indexForTimestamp(series, asOf)
    const occupancy = originIndex >= 0 ? series.values[originIndex] : null
    if (originIndex < 0 || occupancy === null || occupancy === undefined) {
      throw new Error(`No observed P-01 occupancy at ${asOf}`)
    }

    const main = LOT_CATALOG[0]
    const mainOccupied = Math.round(occupancy * main.capacity)
    const mainAvailable = main.capacity - mainOccupied

    const northAvailable = clamp(
      Math.round(mainAvailable * (scenario === 'event' ? 0.55 : 0.78) + 520),
      0,
      LOT_CATALOG[1].capacity,
    )
    const southAvailable = clamp(
      Math.round(mainAvailable * (scenario === 'rain' ? 0.62 : 0.9) + 260),
      0,
      LOT_CATALOG[2].capacity,
    )

    const state = {
      stateId: `state:${asOf}:${scenario}`,
      asOf,
      lots: [
        {
          lotId: main.id,
          timestamp: asOf,
          capacity: main.capacity,
          occupied: mainOccupied,
          available: mainAvailable,
          occupancyRatio: occupancy,
          provenance: {
            source: 'KLCC historical occupancy artifact',
            sourceKind: main.sourceKind,
            datasetId: 'klcc-2016-2017',
            observedAt: asOf,
            qualityFlags: ['historical_replay', 'aggregate_only'],
            note: 'Real historical aggregate occupancy; not a live sensor feed.',
          },
        },
        {
          lotId: LOT_CATALOG[1].id,
          timestamp: asOf,
          capacity: LOT_CATALOG[1].capacity,
          occupied: LOT_CATALOG[1].capacity - northAvailable,
          available: northAvailable,
          occupancyRatio: 1 - northAvailable / LOT_CATALOG[1].capacity,
          provenance: {
            source: 'ParkFlow representative scenario model',
            sourceKind: LOT_CATALOG[1].sourceKind,
            observedAt: asOf,
            qualityFlags: ['synthetic', 'scenario_adjusted'],
            note: 'Simulated backup parking lot; not observed data.',
          },
        },
        {
          lotId: LOT_CATALOG[2].id,
          timestamp: asOf,
          capacity: LOT_CATALOG[2].capacity,
          occupied: LOT_CATALOG[2].capacity - southAvailable,
          available: southAvailable,
          occupancyRatio: 1 - southAvailable / LOT_CATALOG[2].capacity,
          provenance: {
            source: 'ParkFlow representative scenario model',
            sourceKind: LOT_CATALOG[2].sourceKind,
            observedAt: asOf,
            qualityFlags: ['synthetic', 'scenario_adjusted'],
            note: 'Simulated backup parking lot; not observed data.',
          },
        },
      ],
    }

    return parseWithSchema(parkingNetworkStateSchema, state, 'parking network state')
  }

  getTestDates(): string[] {
    if (!this.assets) {
      throw new Error('Repository must be loaded before reading test dates')
    }
    const origins = this.assets.evaluation.testOrigins['1'] ?? []
    return Array.from(new Set(origins.map((value) => value.slice(0, 10)))).sort()
  }

  private async fetchJson(name: string): Promise<unknown> {
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`
    const response = await this.fetcher(`${base}data/${name}`)
    if (!response.ok) {
      throw new Error(`Failed to load ${name}: HTTP ${response.status}`)
    }
    return response.json() as Promise<unknown>
  }
}
