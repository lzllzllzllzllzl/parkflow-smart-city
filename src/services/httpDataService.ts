import type {
  ParkingNetworkState,
  VisualScenario,
} from '../domain/parkflow'
import type {
  ParkingDataAssets,
  ParkingDataRepository,
  ParkingLotDefinition,
} from './dataService'
import {
  StaticHistoricalRepository,
  parseParkingDataAssets,
} from './dataService'

export class HttpParkingDataRepository implements ParkingDataRepository {
  mode: 'api' | 'static_fallback' = 'api'
  private delegate: StaticHistoricalRepository | null = null
  private loading: Promise<ParkingDataAssets> | null = null

  constructor(
    private readonly apiBaseUrl: string,
    private readonly fallbackBaseUrl = '',
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
  ) {}

  load(): Promise<ParkingDataAssets> {
    if (this.delegate) return this.delegate.load()
    if (this.loading) return this.loading

    this.loading = this.loadFromApi()
      .catch(async (error: unknown) => {
        const fallback = new StaticHistoricalRepository(this.fallbackBaseUrl, this.fetcher)
        const assets = await fallback.load()
        assets.meta = {
          ...assets.meta,
          source: 'static_fallback',
          fallbackReason: error instanceof Error ? error.message : String(error),
        }
        this.delegate = fallback
        this.mode = 'static_fallback'
        return assets
      })
      .then((assets) => {
        this.loading = null
        return assets
      })
      .catch((error: unknown) => {
        this.loading = null
        throw error
      })

    return this.loading
  }

  getLotCatalog(): ParkingLotDefinition[] {
    return this.requireDelegate().getLotCatalog()
  }

  getNetworkState(asOf: string, scenario: VisualScenario): ParkingNetworkState {
    return this.requireDelegate().getNetworkState(asOf, scenario)
  }

  getTestDates(): string[] {
    return this.requireDelegate().getTestDates()
  }

  private async loadFromApi(): Promise<ParkingDataAssets> {
    const base = this.apiBaseUrl.endsWith('/')
      ? this.apiBaseUrl.slice(0, -1)
      : this.apiBaseUrl
    const response = await this.fetcher(`${base}/parkflow/bootstrap`)
    if (!response.ok) {
      throw new Error(`ParkFlow API returned HTTP ${response.status}`)
    }
    const payload = (await response.json()) as {
      series: unknown
      modelDoc: unknown
      evaluation: unknown
      lots?: ParkingLotDefinition[]
      meta?: Record<string, unknown>
    }
    const assets = parseParkingDataAssets(
      payload.series,
      payload.modelDoc,
      payload.evaluation,
      payload.meta,
    )
    assets.lots = payload.lots
    this.delegate = StaticHistoricalRepository.fromAssets(assets)
    this.mode = 'api'
    return assets
  }

  private requireDelegate(): StaticHistoricalRepository {
    if (!this.delegate) {
      throw new Error('HTTP repository must be loaded before reading state')
    }
    return this.delegate
  }
}
