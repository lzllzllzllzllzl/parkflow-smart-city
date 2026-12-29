const SLOT_MS = 15 * 60 * 1000

const parseNaive = (value) => Date.parse(`${value}Z`)

const formatNaive = (ms) => new Date(ms).toISOString().slice(0, 19)

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export async function getBootstrap(pool) {
  const [observations, modelResult, evaluationResult, qualityResult, lots] = await Promise.all([
    pool.query(
      `
      SELECT to_char(observed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS observed_at,
             occupancy_ratio
      FROM occupancy_observation
      WHERE lot_id = 'P-01' AND source_kind = 'historical_observed'
      ORDER BY observed_at
      `,
    ),
    pool.query(
      `SELECT document FROM model_artifact WHERE active = true ORDER BY created_at DESC LIMIT 1`,
    ),
    pool.query(
      `SELECT document FROM evaluation_report ORDER BY created_at DESC LIMIT 1`,
    ),
    pool.query(
      `
      SELECT report FROM data_quality_report
      WHERE dataset_id = 'klcc-2016-2017' AND source_kind = 'historical_observed'
      ORDER BY created_at DESC LIMIT 1
      `,
    ),
    getLots(pool),
  ])

  if (!observations.rowCount) throw new Error('No P-01 observations found')
  if (!modelResult.rowCount) throw new Error('No active model artifact found')
  if (!evaluationResult.rowCount) throw new Error('No evaluation report found')

  const start = observations.rows[0].observed_at
  const end = observations.rows.at(-1).observed_at
  const startMs = parseNaive(start)
  const endMs = parseNaive(end)
  const values = Array(Math.round((endMs - startMs) / SLOT_MS) + 1).fill(null)
  for (const row of observations.rows) {
    const index = Math.round((parseNaive(row.observed_at) - startMs) / SLOT_MS)
    values[index] = Number(row.occupancy_ratio)
  }

  return {
    series: {
      schemaVersion: 2,
      capacity: 5500,
      slotMinutes: 15,
      timestampSemantics: 'naive_local',
      start,
      end,
      values,
    },
    modelDoc: modelResult.rows[0].document,
    evaluation: evaluationResult.rows[0].document,
    lots,
    meta: {
      source: 'neon',
      p01NumericSlots: observations.rowCount,
      gridSlots: values.length,
      dataQuality: qualityResult.rows[0]?.report ?? null,
    },
  }
}

export async function getLots(pool) {
  const result = await pool.query(
    `SELECT id, name, capacity, source_kind, time_granularity_minutes, metadata
     FROM parking_lot ORDER BY id`,
  )
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    capacity: row.capacity,
    sourceKind: row.source_kind,
    timeGranularityMinutes: row.time_granularity_minutes,
    metadata: row.metadata,
  }))
}

export async function getState(pool, at, scenario = 'clear') {
  if (!['clear', 'rain', 'event'].includes(scenario)) {
    throw new Error('Unsupported scenario')
  }
  const result = await pool.query(
    `
    SELECT DISTINCT ON (lot_id)
           lot_id,
           to_char(observed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS observed_at,
           capacity,
           occupied,
           available,
           occupancy_ratio,
           source_kind,
           quality_flags
    FROM occupancy_observation
    WHERE observed_at <= $1::timestamp
      AND (
        (lot_id = 'P-01' AND source_kind = 'historical_observed')
        OR (lot_id IN ('P-02', 'P-03') AND source_kind = 'simulated')
      )
    ORDER BY lot_id, observed_at DESC
    `,
    [at],
  )
  const main = result.rows.find((row) => row.lot_id === 'P-01')
  if (!main) throw new Error(`No observed P-01 state at or before ${at}`)

  const mainAvailable = Number(main.available)
  const northAvailable = clamp(
    Math.round(mainAvailable * (scenario === 'event' ? 0.55 : 0.78) + 520),
    0,
    4200,
  )
  const southAvailable = clamp(
    Math.round(mainAvailable * (scenario === 'rain' ? 0.62 : 0.9) + 260),
    0,
    3600,
  )

  return {
    stateId: `state:${at}:${scenario}`,
    asOf: at,
    lots: [
      {
        lotId: 'P-01',
        timestamp: main.observed_at,
        capacity: Number(main.capacity),
        occupied: Number(main.occupied),
        available: mainAvailable,
        occupancyRatio: Number(main.occupancy_ratio),
        provenance: {
          source: 'Neon KLCC historical observation',
          sourceKind: 'historical_observed',
          datasetId: 'klcc-2016-2017',
          observedAt: main.observed_at,
          qualityFlags: main.quality_flags,
          note: 'Real historical aggregate occupancy; not a live sensor feed.',
        },
      },
      {
        lotId: 'P-02',
        timestamp: main.observed_at,
        capacity: 4200,
        occupied: 4200 - northAvailable,
        available: northAvailable,
        occupancyRatio: 1 - northAvailable / 4200,
        provenance: {
          source: 'ParkFlow representative scenario model',
          sourceKind: 'simulated',
          observedAt: main.observed_at,
          qualityFlags: ['synthetic', 'scenario_adjusted'],
          note: 'Simulated backup parking lot; not observed data.',
        },
      },
      {
        lotId: 'P-03',
        timestamp: main.observed_at,
        capacity: 3600,
        occupied: 3600 - southAvailable,
        available: southAvailable,
        occupancyRatio: 1 - southAvailable / 3600,
        provenance: {
          source: 'ParkFlow representative scenario model',
          sourceKind: 'simulated',
          observedAt: main.observed_at,
          qualityFlags: ['synthetic', 'scenario_adjusted'],
          note: 'Simulated backup parking lot; not observed data.',
        },
      },
    ],
  }
}

export async function getDates(pool) {
  const result = await pool.query(
    `SELECT document FROM evaluation_report ORDER BY created_at DESC LIMIT 1`,
  )
  if (!result.rowCount) return []
  const origins = result.rows[0].document?.testOrigins?.['1'] ?? []
  return Array.from(new Set(origins.map((value) => value.slice(0, 10)))).sort()
}

export async function getQuality(pool) {
  const result = await pool.query(
    `
    SELECT report, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
    FROM data_quality_report
    WHERE dataset_id = 'klcc-2016-2017' AND source_kind = 'historical_observed'
    ORDER BY created_at DESC LIMIT 1
    `,
  )
  return result.rows[0] ?? null
}

export async function getEtlRuns(pool, limit = 10) {
  const result = await pool.query(
    `
    SELECT id, source_name, source_sha256, status, rows_processed,
           to_char(started_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS started_at,
           to_char(completed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS completed_at,
           metadata
    FROM etl_run ORDER BY id DESC LIMIT $1
    `,
    [limit],
  )
  return result.rows
}

export async function insertForecast(pool, forecast) {
  const model = await pool.query(`SELECT id FROM model_artifact WHERE active = true LIMIT 1`)
  const result = await pool.query(
    `
    INSERT INTO forecast_run (
      lot_id, origin_time, target_time, horizon_minutes, model,
      occupancy_ratio, available_spaces, intervals, risk_level,
      source_kind, model_artifact_id
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id
    `,
    [
      forecast.lotId,
      forecast.originTime,
      forecast.targetTime,
      forecast.horizonMinutes,
      forecast.model,
      forecast.occupancyRatio,
      forecast.availableSpaces,
      JSON.stringify(forecast.intervals),
      forecast.riskLevel,
      forecast.provenance.sourceKind,
      model.rows[0]?.id ?? null,
    ],
  )
  return result.rows[0].id
}

export async function insertDecision(pool, command, forecastDbId) {
  const result = await pool.query(
    `
    INSERT INTO decision_command (
      policy_id, action, target_lot_ids, reason,
      based_on_forecast_id, parameters, status, issued_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id
    `,
    [
      command.policyId,
      command.action,
      command.targetLotIds,
      command.reason,
      forecastDbId,
      JSON.stringify(command.parameters),
      command.status,
      command.issuedAt,
    ],
  )
  return result.rows[0].id
}

export async function insertFeedback(pool, feedback, commandDbId) {
  const result = await pool.query(
    `
    INSERT INTO execution_feedback (
      command_id, status, executed_at, source_kind,
      before_state, after_state, metrics, message
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id
    `,
    [
      commandDbId,
      feedback.status,
      feedback.executedAt,
      feedback.sourceKind,
      JSON.stringify(feedback.before),
      JSON.stringify(feedback.after),
      JSON.stringify(feedback.metrics),
      feedback.message,
    ],
  )
  await pool.query(
    `UPDATE decision_command SET status = $1 WHERE id = $2`,
    [feedback.status === 'executed' ? 'executed' : 'failed', commandDbId],
  )
  return result.rows[0].id
}

export { formatNaive }
