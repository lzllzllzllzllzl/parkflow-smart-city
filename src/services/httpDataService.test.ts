import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { assetFetcher } from '../test/assetFetcher'
import { HttpParkingDataRepository } from './httpDataService'

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url))
const lots = [
  { id: 'P-01', name: 'KLCC MAIN', capacity: 5500, sourceKind: 'historical_observed' as const },
  { id: 'P-02', name: 'NORTH DECK', capacity: 4200, sourceKind: 'simulated' as const },
  { id: 'P-03', name: 'SOUTH LOT', capacity: 3600, sourceKind: 'simulated' as const },
]

function bootstrapPayload() {
  return {
    series: JSON.parse(readFileSync(`${dataDir}klcc-occupancy.json`, 'utf8')),
    modelDoc: JSON.parse(readFileSync(`${dataDir}sae-crb.json`, 'utf8')),
    evaluation: JSON.parse(readFileSync(`${dataDir}klcc-evaluation.json`, 'utf8')),
    lots,
    meta: { source: 'neon', p01NumericSlots: 37720 },
  }
}

describe('HttpParkingDataRepository', () => {
  it('loads validated assets from the API and preserves lot provenance', async () => {
    const fallback = assetFetcher()
    const fetcher: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/parkflow/bootstrap')) {
        return new Response(JSON.stringify(bootstrapPayload()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return fallback(input, init)
    }
    const repository = new HttpParkingDataRepository('/api', '', fetcher)
    const assets = await repository.load()
    const state = repository.getNetworkState('2017-06-26T12:00:00', 'clear')

    expect(repository.mode).toBe('api')
    expect(assets.meta?.source).toBe('neon')
    expect(repository.getLotCatalog()).toEqual(lots)
    expect(state.lots.find((lot) => lot.lotId === 'P-01')?.provenance.sourceKind).toBe(
      'historical_observed',
    )
    expect(state.lots.find((lot) => lot.lotId === 'P-02')?.provenance.sourceKind).toBe(
      'simulated',
    )
  })

  it('falls back explicitly to static assets when the API is unavailable', async () => {
    const fallback = assetFetcher()
    const fetcher: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/parkflow/bootstrap')) {
        throw new Error('API unavailable')
      }
      return fallback(input, init)
    }
    const repository = new HttpParkingDataRepository('/api', '', fetcher)
    const assets = await repository.load()

    expect(repository.mode).toBe('static_fallback')
    expect(assets.meta?.source).toBe('static_fallback')
    expect(assets.meta?.fallbackReason).toMatch(/API unavailable/)
    expect(repository.getTestDates()).toContain('2017-06-26')
  })
})
