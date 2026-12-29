import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  decisionContextSchema,
  parseWithSchema,
  type DecisionCommand,
  type ForecastResult,
  type ParkingNetworkState,
  type TwinFrame,
  type VisualScenario,
} from '../domain/parkflow'
import {
  nearestValidOrigin,
  type DayPoint,
  type Horizon,
  type InferenceResult,
  type PaperModel,
} from '../lib/sae'
import type { ParkingDataAssets } from '../services/dataService'
import { createParkingDataRepository } from '../services/repositoryFactory'
import { ThresholdDecisionPolicy } from '../services/decisionService'
import { ForecastService } from '../services/forecastService'
import { persistExecution, type ExecutionPersistenceResult } from '../services/executionService'
import { applyDecision, buildTwinFrame, type TwinTransition } from '../services/twinSimulator'

export interface ParkFlowSelection {
  selectedDate: string
  slot: number
  scenario: VisualScenario
  horizonMinutes: 15 | 60 | 120 | 180
  model: PaperModel
}

interface ReplayFrame {
  selectionKey: string
  originResult: InferenceResult
  networkState: ParkingNetworkState
  forecast: ForecastResult
  decision: DecisionCommand
  frame: TwinFrame
}

interface AppliedResponse {
  transition: TwinTransition
  persistence: ExecutionPersistenceResult | null
}

const toHorizon = (minutes: ParkFlowSelection['horizonMinutes']): Horizon => {
  switch (minutes) {
    case 15:
      return 1
    case 60:
      return 4
    case 120:
      return 8
    case 180:
      return 12
  }
}

const slotFromTimestamp = (timestamp: string) =>
  Number(timestamp.slice(11, 13)) * 4 + Math.floor(Number(timestamp.slice(14, 16)) / 15)

export function useParkFlowController(selection: ParkFlowSelection) {
  const repository = useMemo(() => createParkingDataRepository(), [])
  const forecastService = useMemo(() => new ForecastService(repository), [repository])
  const policy = useMemo(() => new ThresholdDecisionPolicy(), [])
  const selectionKey = `${selection.selectedDate}:${selection.slot}:${selection.scenario}:${selection.horizonMinutes}:${selection.model}`

  const [assets, setAssets] = useState<ParkingDataAssets | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [replay, setReplay] = useState<ReplayFrame | null>(null)
  const [appliedResponse, setAppliedResponse] = useState<AppliedResponse | null>(null)
  const [dayPoints, setDayPoints] = useState<DayPoint[]>([])
  const selectionReady = replay?.selectionKey === selectionKey

  useEffect(() => {
    let cancelled = false
    repository
      .load()
      .then((loaded) => {
        if (!cancelled) setAssets(loaded)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [repository])

  useEffect(() => {
    if (!assets) return
    let cancelled = false
    setDayPoints([])
    forecastService
      .getDaySeries(selection.selectedDate, selection.horizonMinutes, selection.model)
      .then((points) => {
        if (!cancelled) setDayPoints(points)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [assets, forecastService, selection.selectedDate, selection.horizonMinutes, selection.model])

  useEffect(() => {
    if (!assets) return
    let cancelled = false

    const result = nearestValidOrigin(
      assets.series,
      assets.modelDoc,
      selection.selectedDate,
      selection.slot,
      toHorizon(selection.horizonMinutes),
      selection.model,
    )
    if (!result) {
      setReplay(null)
      setAppliedResponse(null)
      return
    }

    const state = repository.getNetworkState(result.originTime, selection.scenario)

    forecastService
      .forecast({
        originTime: result.originTime,
        horizonMinutes: selection.horizonMinutes,
        model: selection.model,
      })
      .then((nextForecast) => {
        if (cancelled) return
        const context = parseWithSchema(
          decisionContextSchema,
          { state, forecast: nextForecast },
          'decision context',
        )
        const nextDecision = policy.decide(context)
        const nextFrame = buildTwinFrame({
          state,
          slot: slotFromTimestamp(result.originTime),
          decision: nextDecision,
        })
        setReplay({
          selectionKey,
          originResult: result,
          networkState: state,
          forecast: nextForecast,
          decision: nextDecision,
          frame: nextFrame,
        })
        setAppliedResponse(null)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error))
        }
      })

    return () => {
      cancelled = true
    }
  }, [
    assets,
    forecastService,
    policy,
    repository,
    selectionKey,
    selection.selectedDate,
    selection.slot,
    selection.scenario,
    selection.horizonMinutes,
    selection.model,
  ])

  const applyResponse = useCallback(() => {
    if (!replay || !selectionReady) return null
    const { networkState, decision, originResult, forecast } = replay
    const nextTransition = applyDecision({
      state: networkState,
      slot: slotFromTimestamp(originResult.originTime),
      decision,
    })

    if (repository.mode === 'api' && assets?.meta?.executionPersistence !== false) {
      setAppliedResponse({ transition: nextTransition, persistence: null })
      void persistExecution(
        import.meta.env.VITE_API_BASE_URL,
        forecast,
        decision,
        nextTransition.feedback,
      ).then((persistence) => {
        setAppliedResponse((current) =>
          current?.transition === nextTransition ? { ...current, persistence } : current,
        )
      })
    } else {
      setAppliedResponse({
        transition: nextTransition,
        persistence: { status: 'skipped', error: 'This data source does not persist executions' },
      })
    }

    return nextTransition.feedback
  }, [replay, selectionReady, repository, assets])

  const dates = useMemo(() => (assets ? repository.getTestDates() : []), [assets, repository])
  const displaySlot = replay ? slotFromTimestamp(replay.originResult.originTime) : selection.slot
  const transition = appliedResponse?.transition ?? null
  const frame = transition?.frame ?? replay?.frame ?? null
  const getDaySeries = useCallback(
    (date: string) =>
      forecastService.getDaySeries(date, selection.horizonMinutes, selection.model),
    [forecastService, selection.horizonMinutes, selection.model],
  )

  return {
    assets,
    series: assets?.series ?? null,
    modelDoc: assets?.modelDoc ?? null,
    evaluation: assets?.evaluation ?? null,
    loadError,
    dataMode: repository.mode ?? 'static',
    dates,
    originResult: replay?.originResult ?? null,
    networkState: replay?.networkState ?? null,
    forecast: replay?.forecast ?? null,
    decision: replay?.decision ?? null,
    selectionReady,
    baseFrame: replay?.frame ?? null,
    frame,
    transition,
    persistence: appliedResponse?.persistence ?? null,
    dayPoints,
    displaySlot,
    getDaySeries,
    responseApplied: frame?.execution?.status === 'executed',
    applyResponse,
  }
}
