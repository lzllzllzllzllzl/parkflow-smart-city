import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { StaticHistoricalRepository } from './dataService'
import { assetFetcher } from '../test/assetFetcher'

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url))

describe('StaticHistoricalRepository', () => {
  it('loads and validates the real historical assets', async () => {
    const repository = new StaticHistoricalRepository('', assetFetcher())
    const assets = await repository.load()

    expect(assets.series.values).toHaveLength(51067)
    expect(assets.series.values.filter((value) => value !== null)).toHaveLength(37319)
    expect(assets.modelDoc.featureNames).toHaveLength(33)
    expect(Object.keys(assets.modelDoc.horizons).sort()).toEqual(['1', '12', '4', '8'])
    expect(assets.evaluation.dataQuality.rows_total).toBe(47605)
  })

  it('keeps P-01 observed and P-02/P-03 simulated', async () => {
    const repository = new StaticHistoricalRepository('', assetFetcher())
    await repository.load()
    const state = repository.getNetworkState('2017-06-26T12:00:00', 'clear')

    const main = state.lots.find((lot) => lot.lotId === 'P-01')
    const north = state.lots.find((lot) => lot.lotId === 'P-02')
    const south = state.lots.find((lot) => lot.lotId === 'P-03')

    expect(main?.provenance.sourceKind).toBe('historical_observed')
    expect(north?.provenance.sourceKind).toBe('simulated')
    expect(south?.provenance.sourceKind).toBe('simulated')
    expect(main!.occupied + main!.available).toBe(main!.capacity)
    expect(north!.occupied + north!.available).toBe(north!.capacity)
  })

  it('rejects a timestamp without an observed numeric value', async () => {
    const repository = new StaticHistoricalRepository('', assetFetcher())
    await repository.load()
    expect(() => repository.getNetworkState('2017-08-10T00:00:00', 'clear')).toThrow(
      /No observed P-01 occupancy/,
    )
  })

  it('calls the browser fetch implementation with its Window receiver', async () => {
    const originalFetch = globalThis.fetch
    const delegate = assetFetcher()
    globalThis.fetch = async function (this: unknown, input, init) {
      expect(this).toBe(globalThis)
      return delegate(input, init)
    }

    try {
      const repository = new StaticHistoricalRepository('')
      await expect(repository.load()).resolves.toBeDefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('rejects mismatched capacities across assets', async () => {
    const modelDoc = JSON.parse(readFileSync(`${dataDir}sae-crb.json`, 'utf8'))
    modelDoc.capacity = 999
    const repository = new StaticHistoricalRepository(
      '',
      assetFetcher({ 'sae-crb.json': modelDoc }),
    )
    await expect(repository.load()).rejects.toThrow(/capacities do not match/)
  })
})
