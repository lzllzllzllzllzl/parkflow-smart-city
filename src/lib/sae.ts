export type Horizon = 1 | 4 | 8 | 12
export type PaperModel =
  | 'persistence'
  | 'seasonal_yesterday'
  | 'seasonal_lastweek'
  | 'damped_momentum'
  | 'ridge'
  | 'sae'
  | 'sae_alert'

export interface OccupancySeries {
  schemaVersion: number
  capacity: number
  slotMinutes: number
  timestampSemantics: 'naive_local'
  start: string
  end: string
  values: Array<number | null>
}

export interface ConformalLevel {
  global: [number, number]
  regimes: Array<[number, number]>
  counts: number[]
}

export interface ConformalCalibrator {
  scaleFloor: number
  regimeEdges: [number, number]
  minRegimeSamples: number
  levels: Record<string, ConformalLevel>
}

export interface RidgeArtifact {
  kind: 'ridge'
  alpha: number
  features: string[]
  intercept: number
  mean: number[]
  scale: number[]
  coef: number[]
}

export interface MomentumArtifact {
  kind: 'damped_momentum'
  beta: number
}

export interface EnsembleArtifact {
  kind: 'sae' | 'sae_alert'
  ridgeWeight: number
  alertThreshold: number
  conformal: ConformalCalibrator
}

export interface ModelArtifact {
  kind: string
  alpha?: number
  features?: string[]
  intercept?: number
  mean?: number[]
  scale?: number[]
  coef?: number[]
  beta?: number
  ridgeWeight?: number
  alertThreshold: number
  conformal: ConformalCalibrator
}

export interface SaeModelDocument {
  schemaVersion: number
  capacity: number
  slotMinutes: number
  timestampSemantics: 'naive_local'
  featureReferenceStart: string
  featureNames: string[]
  conformalConfig: {
    levels: number[]
    regimeEdges: [number, number]
    scaleFloor: number
    minRegimeSamples: number
  }
  horizons: Record<string, Record<PaperModel, ModelArtifact>>
  evaluation: {
    trainEnd: string
    validationEnd: string
    testEnd: string
    maseScale: number
  }
  source: {
    name: string
    sha256: string
    rawRows: number
  }
}

export interface EvaluationDocument {
  schemaVersion: number
  protocol?: Record<string, unknown>
  dataQuality: Record<string, unknown>
  metrics: Array<Record<string, unknown>>
  intervals: Array<Record<string, unknown>>
  alerts: Array<Record<string, unknown>>
  ablations: Array<Record<string, unknown>>
  bootstrap: Array<Record<string, unknown>>
  evaluationSlices?: Array<Record<string, unknown>>
  rollingValidation?: Array<Record<string, unknown>>
  testOrigins: Record<string, string[]>
  testRowsByHorizon: Record<string, number>
  defaultDate: string
  limitations: string[]
}

export interface InferenceResult {
  originIndex: number
  originTime: string
  targetTime: string
  actual: number | null
  originOccupancy: number
  scale: number
  prediction: number
  lower80: number
  upper80: number
  lower90: number
  upper90: number
  lower95: number
  upper95: number
  alert: boolean
  threshold: number
}

export interface DayPoint {
  slot: number
  originTime: string
  targetTime: string
  originOccupancy: number
  nextSlotOccupancy: number | null
  actual: number | null
  prediction: number
  lower90: number
  upper90: number
  alert: boolean
}

export const SLOT_MS = 15 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

export function parseNaiveTimestamp(iso: string): number {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!match) throw new Error(`Invalid naive timestamp: ${iso}`)
  const [, year, month, day, hour, minute, second = '0'] = match
  return Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  )
}

export function formatNaiveTimestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19)
}

export function indexForTimestamp(series: OccupancySeries, iso: string): number {
  const start = parseNaiveTimestamp(series.start)
  const index = Math.round((parseNaiveTimestamp(iso) - start) / SLOT_MS)
  if (index < 0 || index >= series.values.length) return -1
  const expected = start + index * SLOT_MS
  return expected === parseNaiveTimestamp(iso) ? index : -1
}

export function timestampForIndex(series: OccupancySeries, index: number): string {
  return formatNaiveTimestamp(parseNaiveTimestamp(series.start) + index * SLOT_MS)
}

const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length

const populationStd = (values: number[]) => {
  const avg = mean(values)
  return Math.sqrt(mean(values.map((value) => (value - avg) ** 2)))
}

const dayOfYearUtc = (ms: number) => {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  const start = Date.UTC(year, 0, 1)
  return Math.floor((ms - start) / DAY_MS) + 1
}

const calendarFeatures = (targetMs: number, referenceMs: number) => {
  const date = new Date(targetMs)
  const slot = date.getUTCHours() * 4 + Math.floor(date.getUTCMinutes() / 15)
  const dayAngle = (2 * Math.PI * slot) / 96
  const dow = (date.getUTCDay() + 6) % 7
  const yearAngle = (2 * Math.PI * (dayOfYearUtc(targetMs) - 1)) / 365.25
  const trend = (targetMs - referenceMs) / (30 * DAY_MS)

  const features: number[] = []
  for (let order = 1; order <= 4; order += 1) {
    features.push(Math.sin(order * dayAngle), Math.cos(order * dayAngle))
  }
  for (let day = 0; day < 7; day += 1) features.push(dow === day ? 1 : 0)
  features.push(dow >= 5 ? 1 : 0, Math.sin(yearAngle), Math.cos(yearAngle), trend)
  return features
}

interface FeatureContext {
  features: number[]
  originOccupancy: number
  scale: number
  targetMs: number
}

export function buildFeatures(
  series: OccupancySeries,
  model: SaeModelDocument,
  originIndex: number,
  horizon: Horizon,
): FeatureContext | null {
  const values = series.values
  const requiredIndices = [
    originIndex,
    originIndex - 1,
    originIndex - 3,
    originIndex - 15,
    originIndex - 95,
    originIndex - 671,
    originIndex - (96 - horizon),
    originIndex - (672 - horizon),
  ]
  if (requiredIndices.some((index) => index < 0 || index >= values.length)) return null

  const read = (index: number) => values[index]
  const occ = read(originIndex)
  const occ1 = read(originIndex - 1)
  const occ3 = read(originIndex - 3)
  const occ15 = read(originIndex - 15)
  const occ95 = read(originIndex - 95)
  const occ671 = read(originIndex - 671)
  const yesterday = read(originIndex - (96 - horizon))
  const lastweek = read(originIndex - (672 - horizon))
  const localValues = [occ, occ1, occ3, occ15, occ95, occ671, yesterday, lastweek]
  if (localValues.some((value) => value === null || value === undefined)) return null

  const rollingFeatures: number[] = []
  for (const window of [4, 16, 96]) {
    const start = originIndex - window + 1
    if (start < 0) return null
    const windowValues = values.slice(start, originIndex + 1)
    if (windowValues.some((value) => value === null || value === undefined)) return null
    rollingFeatures.push(mean(windowValues as number[]), populationStd(windowValues as number[]))
  }

  const targetMs =
    parseNaiveTimestamp(series.start) + (originIndex + horizon) * SLOT_MS
  const referenceMs = parseNaiveTimestamp(model.featureReferenceStart)
  const features = [
    ...calendarFeatures(targetMs, referenceMs),
    occ as number,
    occ1 as number,
    occ3 as number,
    occ15 as number,
    occ95 as number,
    occ671 as number,
    yesterday as number,
    lastweek as number,
    ...rollingFeatures,
  ]

  if (features.length !== model.featureNames.length) return null
  if (features.some((value) => !Number.isFinite(value))) return null

  return {
    features,
    originOccupancy: occ as number,
    scale: Math.max(rollingFeatures[3], model.conformalConfig.scaleFloor),
    targetMs,
  }
}

const ridgePredict = (artifact: RidgeArtifact, features: number[]) => {
  const standardized = features.map(
    (value, index) => (value - artifact.mean[index]) / artifact.scale[index],
  )
  return (
    artifact.intercept +
    standardized.reduce((sum, value, index) => sum + value * artifact.coef[index], 0)
  )
}

const momentumPredict = (
  artifact: MomentumArtifact,
  originOccupancy: number,
  occ3: number,
  horizon: Horizon,
) => clamp01(originOccupancy + artifact.beta * (horizon / 3) * (originOccupancy - occ3))

export function predictModel(
  modelDoc: SaeModelDocument,
  context: FeatureContext,
  horizon: Horizon,
  model: PaperModel,
): number {
  const artifacts = modelDoc.horizons[String(horizon)]
  const ridge = artifacts.ridge as RidgeArtifact
  const momentum = artifacts.damped_momentum as MomentumArtifact
  const ridgeValue = clamp01(ridgePredict(ridge, context.features))
  const momentumValue = momentumPredict(
    momentum,
    context.originOccupancy,
    context.features[21],
    horizon,
  )

  if (model === 'persistence') return context.originOccupancy
  if (model === 'seasonal_yesterday') return context.features[25]
  if (model === 'seasonal_lastweek') return context.features[26]
  if (model === 'damped_momentum') return momentumValue
  if (model === 'ridge') return ridgeValue
  if (model === 'sae') {
    const weight = (artifacts.sae as EnsembleArtifact).ridgeWeight
    return clamp01(weight * ridgeValue + (1 - weight) * momentumValue)
  }
  const weight = (artifacts.sae_alert as EnsembleArtifact).ridgeWeight
  return clamp01(weight * ridgeValue + (1 - weight) * momentumValue)
}

export function conformalBand(
  calibrator: ConformalCalibrator,
  prediction: number,
  originOccupancy: number,
  scale: number,
  level: 0.8 | 0.9 | 0.95,
): [number, number] {
  const data = calibrator.levels[String(level)]
  const [lowEdge, highEdge] = calibrator.regimeEdges
  const regime = originOccupancy < lowEdge ? 0 : originOccupancy < highEdge ? 1 : 2
  const quantiles =
    data.counts[regime] >= calibrator.minRegimeSamples
      ? data.regimes[regime]
      : data.global
  const localScale = Math.max(scale, calibrator.scaleFloor)
  return [
    clamp01(prediction + quantiles[0] * localScale),
    clamp01(prediction + quantiles[1] * localScale),
  ]
}

export function runInference(
  series: OccupancySeries,
  modelDoc: SaeModelDocument,
  originIso: string,
  horizon: Horizon,
  model: PaperModel = 'sae',
): InferenceResult | null {
  const originIndex = indexForTimestamp(series, originIso)
  if (originIndex < 0) return null
  const context = buildFeatures(series, modelDoc, originIndex, horizon)
  if (!context) return null

  const prediction = predictModel(modelDoc, context, horizon, model)
  const artifact = modelDoc.horizons[String(horizon)][model]
  const calibrator = artifact.conformal
  const [lower80, upper80] = conformalBand(
    calibrator,
    prediction,
    context.originOccupancy,
    context.scale,
    0.8,
  )
  const [lower90, upper90] = conformalBand(
    calibrator,
    prediction,
    context.originOccupancy,
    context.scale,
    0.9,
  )
  const [lower95, upper95] = conformalBand(
    calibrator,
    prediction,
    context.originOccupancy,
    context.scale,
    0.95,
  )
  const actualIndex = originIndex + horizon
  const actual = actualIndex < series.values.length ? series.values[actualIndex] : null

  return {
    originIndex,
    originTime: timestampForIndex(series, originIndex),
    targetTime: formatNaiveTimestamp(context.targetMs),
    actual,
    originOccupancy: context.originOccupancy,
    scale: context.scale,
    prediction,
    lower80,
    upper80,
    lower90,
    upper90,
    lower95,
    upper95,
    alert: prediction >= artifact.alertThreshold,
    threshold: artifact.alertThreshold,
  }
}

export function buildDaySeries(
  series: OccupancySeries,
  modelDoc: SaeModelDocument,
  date: string,
  horizon: Horizon,
  model: PaperModel = 'sae',
): DayPoint[] {
  const points: DayPoint[] = []
  for (let slot = 0; slot < 96; slot += 1) {
    const time = `${String(Math.floor(slot / 4)).padStart(2, '0')}:${String(
      (slot % 4) * 15,
    ).padStart(2, '0')}:00`
    const result = runInference(series, modelDoc, `${date}T${time}`, horizon, model)
    if (!result) continue
    points.push({
      slot,
      originTime: result.originTime,
      targetTime: result.targetTime,
      originOccupancy: result.originOccupancy,
      nextSlotOccupancy: series.values[result.originIndex + 1] ?? null,
      actual: result.actual,
      prediction: result.prediction,
      lower90: result.lower90,
      upper90: result.upper90,
      alert: result.alert,
    })
  }
  return points
}

export function nearestValidOrigin(
  series: OccupancySeries,
  modelDoc: SaeModelDocument,
  date: string,
  slot: number,
  horizon: Horizon,
  model: PaperModel = 'sae',
): InferenceResult | null {
  for (let distance = 0; distance < 96; distance += 1) {
    for (const candidate of [slot - distance, slot + distance]) {
      if (candidate < 0 || candidate > 95) continue
      const time = `${String(Math.floor(candidate / 4)).padStart(2, '0')}:${String(
        (candidate % 4) * 15,
      ).padStart(2, '0')}:00`
      const result = runInference(series, modelDoc, `${date}T${time}`, horizon, model)
      if (result) return result
    }
  }
  return null
}

export const paperModelLabels: Record<PaperModel, string> = {
  persistence: 'Persistence',
  seasonal_yesterday: '昨日季节',
  seasonal_lastweek: '上周季节',
  damped_momentum: 'Damped Momentum',
  ridge: 'Ridge',
  sae: 'SAE',
  sae_alert: 'SAE-Alert',
}

export const paperModelOrder: PaperModel[] = [
  'persistence',
  'damped_momentum',
  'ridge',
  'sae',
  'sae_alert',
]
