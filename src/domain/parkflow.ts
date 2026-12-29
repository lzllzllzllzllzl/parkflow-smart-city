import { z } from 'zod'

export const DATA_SOURCE_KINDS = [
  'historical_observed',
  'simulated',
  'live_sensor',
  'live_api',
] as const

export const DECISION_ACTIONS = [
  'maintain',
  'divert_north',
  'recommend_overflow',
  'reserve_near_entrance',
] as const

export const FORECAST_MODELS = [
  'persistence',
  'seasonal_yesterday',
  'seasonal_lastweek',
  'damped_momentum',
  'ridge',
  'sae',
  'sae_alert',
] as const

export const VISUAL_SCENARIOS = ['clear', 'rain', 'event'] as const

export const dataSourceKindSchema = z.enum(DATA_SOURCE_KINDS)
export const decisionActionSchema = z.enum(DECISION_ACTIONS)
export const forecastModelSchema = z.enum(FORECAST_MODELS)
export const visualScenarioSchema = z.enum(VISUAL_SCENARIOS)
export const riskLevelSchema = z.enum(['normal', 'watch', 'alert'])
export const twinSpotStateSchema = z.enum([
  'available',
  'occupied',
  'recommended',
  'reserved',
])

export const provenanceSchema = z.object({
  source: z.string().min(1),
  sourceKind: dataSourceKindSchema,
  datasetId: z.string().optional(),
  observedAt: z.string().optional(),
  importedAt: z.string().optional(),
  qualityFlags: z.array(z.string()).default([]),
  note: z.string().optional(),
})

export const parkingLotStateSchema = z
  .object({
    lotId: z.string().min(1),
    timestamp: z.string().min(1),
    capacity: z.number().int().positive(),
    occupied: z.number().int().nonnegative(),
    available: z.number().int().nonnegative(),
    occupancyRatio: z.number().min(0).max(1),
    provenance: provenanceSchema,
  })
  .refine((value) => value.occupied + value.available === value.capacity, {
    message: 'occupied + available must equal capacity',
    path: ['available'],
  })

export const parkingNetworkStateSchema = z.object({
  stateId: z.string().min(1),
  asOf: z.string().min(1),
  lots: z.array(parkingLotStateSchema).min(1),
})

export const forecastIntervalSchema = z
  .object({
    lower: z.number().min(0).max(1),
    upper: z.number().min(0).max(1),
  })
  .refine((value) => value.lower <= value.upper, {
    message: 'interval lower bound must not exceed upper bound',
    path: ['upper'],
  })

export const forecastResultSchema = z.object({
  forecastId: z.string().min(1),
  lotId: z.string().min(1),
  originObservationId: z.string().min(1),
  originTime: z.string().min(1),
  targetTime: z.string().min(1),
  horizonMinutes: z.number().int().positive(),
  model: forecastModelSchema,
  occupancyRatio: z.number().min(0).max(1),
  availableSpaces: z.number().int().nonnegative(),
  intervals: z.object({
    level80: forecastIntervalSchema,
    level90: forecastIntervalSchema,
    level95: forecastIntervalSchema,
  }),
  riskLevel: riskLevelSchema,
  alert: z.boolean(),
  threshold: z.number().min(0).max(1),
  provenance: provenanceSchema,
})

export const decisionContextSchema = z.object({
  state: parkingNetworkStateSchema,
  forecast: forecastResultSchema,
  constraints: z
    .object({
      watchThreshold: z.number().min(0).max(1).default(0.9),
      maxDivertedVehicles: z.number().int().nonnegative().default(240),
      reservedSpotCount: z.number().int().nonnegative().default(6),
    })
    .default({
      watchThreshold: 0.9,
      maxDivertedVehicles: 240,
      reservedSpotCount: 6,
    }),
})

export const decisionCommandSchema = z.object({
  commandId: z.string().min(1),
  policyId: z.string().min(1),
  action: decisionActionSchema,
  targetLotIds: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1),
  basedOnForecastId: z.string().min(1),
  issuedAt: z.string().min(1),
  status: z.enum(['proposed', 'executed', 'failed']),
  parameters: z.object({
    divertedVehicles: z.number().int().nonnegative().optional(),
    reservedSpotCount: z.number().int().nonnegative().optional(),
    reservedSpotIds: z.array(z.number().int().nonnegative()).optional(),
    routeTargetLotId: z.string().optional(),
  }),
})

export const executionMetricsSchema = z.object({
  divertedVehicles: z.number().int().nonnegative(),
  reservedSpotCount: z.number().int().nonnegative(),
  p01ProjectedOccupancy: z.number().min(0).max(1),
  p02ProjectedOccupancy: z.number().min(0).max(1),
  estimatedQueueDelta: z.number(),
})

export const executionFeedbackSchema = z.object({
  feedbackId: z.string().min(1),
  commandId: z.string().min(1),
  status: z.enum(['executed', 'noop', 'rejected']),
  executedAt: z.string().min(1),
  sourceKind: z.literal('simulated'),
  before: parkingNetworkStateSchema,
  after: parkingNetworkStateSchema,
  metrics: executionMetricsSchema,
  message: z.string().min(1),
})

export const twinVehicleSchema = z.object({
  id: z.string().min(1),
  state: z.enum(['approaching', 'queued', 'parked', 'leaving', 'diverted']),
  lotId: z.string().min(1),
  spotId: z.string().nullable(),
  progress: z.number().min(0).max(1),
  sourceKind: z.literal('simulated'),
})

export const twinFrameSchema = z.object({
  observed: parkingNetworkStateSchema,
  projected: parkingNetworkStateSchema,
  spotStates: z.array(twinSpotStateSchema),
  recommendedSpot: z.number().int().nonnegative().nullable(),
  decision: decisionCommandSchema.nullable(),
  execution: executionFeedbackSchema.nullable(),
  riskLevel: riskLevelSchema,
  vehicles: z.array(twinVehicleSchema),
  queueLength: z.number().int().nonnegative(),
})

export type DataSourceKind = z.infer<typeof dataSourceKindSchema>
export type DecisionAction = z.infer<typeof decisionActionSchema>
export type ForecastModel = z.infer<typeof forecastModelSchema>
export type VisualScenario = z.infer<typeof visualScenarioSchema>
export type RiskLevel = z.infer<typeof riskLevelSchema>
export type TwinSpotState = z.infer<typeof twinSpotStateSchema>
export type Provenance = z.infer<typeof provenanceSchema>
export type ParkingLotState = z.infer<typeof parkingLotStateSchema>
export type ParkingNetworkState = z.infer<typeof parkingNetworkStateSchema>
export type ForecastInterval = z.infer<typeof forecastIntervalSchema>
export type ForecastResult = z.infer<typeof forecastResultSchema>
export type DecisionContext = z.infer<typeof decisionContextSchema>
export type DecisionCommand = z.infer<typeof decisionCommandSchema>
export type ExecutionMetrics = z.infer<typeof executionMetricsSchema>
export type ExecutionFeedback = z.infer<typeof executionFeedbackSchema>
export type TwinVehicle = z.infer<typeof twinVehicleSchema>
export type TwinFrame = z.infer<typeof twinFrameSchema>

export function parseWithSchema<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    throw new Error(`${label} validation failed: ${details}`)
  }
  return result.data
}
