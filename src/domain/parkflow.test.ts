import { describe, expect, it } from 'vitest'
import {
  forecastResultSchema,
  parseWithSchema,
  parkingLotStateSchema,
  provenanceSchema,
} from './parkflow'
import { testForecast, testNetworkState } from '../test/parkflowFixtures'

describe('ParkFlow domain schemas', () => {
  it('rejects provenance that is not an explicit source kind', () => {
    const result = provenanceSchema.safeParse({
      source: 'unknown',
      sourceKind: 'real_time',
    })
    expect(result.success).toBe(false)
  })

  it('rejects lot state whose capacity does not reconcile', () => {
    const lot = testNetworkState.lots[0]
    const result = parkingLotStateSchema.safeParse({
      ...lot,
      available: lot.available + 1,
    })
    expect(result.success).toBe(false)
  })

  it('rejects inverted forecast intervals', () => {
    const result = forecastResultSchema.safeParse({
      ...testForecast,
      intervals: {
        ...testForecast.intervals,
        level90: { lower: 0.99, upper: 0.9 },
      },
    })
    expect(result.success).toBe(false)
  })

  it('reports the validation label and field path', () => {
    expect(() =>
      parseWithSchema(provenanceSchema, { source: 'x', sourceKind: 'bad' }, 'test provenance'),
    ).toThrow(/test provenance validation failed.*sourceKind/)
  })
})
