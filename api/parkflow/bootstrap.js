import publishedSeries from '../../public/data/klcc-occupancy.json' with { type: 'json' }
import modelDoc from '../../public/data/sae-crb.json' with { type: 'json' }
import evaluation from '../../public/data/klcc-evaluation.json' with { type: 'json' }
import { createNeonReadHandler } from '../../server/neonReadApi.js'

export function matchPublishedObservations(series, rows) {
  const start = Date.parse(`${series.start}Z`)
  const slotMilliseconds = series.slotMinutes * 60_000
  const values = Array(series.values.length).fill(null)

  for (const row of rows) {
    const slot = (Date.parse(`${row.observed_at}Z`) - start) / slotMilliseconds
    if (!Number.isInteger(slot) || slot < 0 || slot >= values.length) continue
    const published = series.values[slot]
    const stored = Number(row.occupancy_ratio)
    if (typeof published === 'number' && stored === published) values[slot] = stored
  }

  // The public response must match the snapshot already served by the website.
  if (values.some((value, slot) => value !== series.values[slot])) {
    throw new Error('Neon does not match the published occupancy snapshot')
  }

  return { ...series, values }
}

export default createNeonReadHandler(async (pool) => {
  const { rows } = await pool.query(
    `
    SELECT to_char(observed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS observed_at, occupancy_ratio
    FROM occupancy_observation
    WHERE lot_id = 'P-01' AND source_kind = 'historical_observed'
      AND observed_at BETWEEN $1::timestamp AND $2::timestamp
    `,
    [publishedSeries.start, publishedSeries.end],
  )
  return {
    series: matchPublishedObservations(publishedSeries, rows),
    modelDoc,
    evaluation,
    meta: { source: 'neon', executionPersistence: false },
  }
})
