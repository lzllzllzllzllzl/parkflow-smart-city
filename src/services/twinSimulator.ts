import {
  executionFeedbackSchema,
  parseWithSchema,
  twinFrameSchema,
  type DecisionCommand,
  type ExecutionFeedback,
  type ParkingLotState,
  type ParkingNetworkState,
  type TwinFrame,
} from '../domain/parkflow'
import {
  chooseRecommendedSpot,
  createParkingSpots,
  getSpotStates,
  type ParkingSpot,
} from '../lib/simulation'

const PARKING_SPOTS = createParkingSpots()

export interface TwinFrameInput {
  state: ParkingNetworkState
  slot: number
  decision: DecisionCommand
  execution?: ExecutionFeedback | null
}

export interface TwinTransition {
  frame: TwinFrame
  feedback: ExecutionFeedback
}

const actionIdByCommand: Record<DecisionCommand['action'], number> = {
  maintain: 0,
  divert_north: 1,
  recommend_overflow: 2,
  reserve_near_entrance: 3,
}

export function buildTwinFrame(input: TwinFrameInput): TwinFrame {
  const projected = input.execution?.after ?? input.state
  const decision = input.execution
    ? { ...input.decision, status: 'executed' as const }
    : input.decision
  const main = getLot(projected, 'P-01')
  const baseStates = getSpotStates(
    PARKING_SPOTS,
    main.available,
    input.slot,
    null,
  )
  const reservedSpotIds =
    input.execution?.status === 'executed' &&
    input.decision.action === 'reserve_near_entrance'
      ? chooseReservedSpots(baseStates, input.decision.parameters.reservedSpotCount ?? 0)
      : []
  const recommendedSpot =
    input.decision.action === 'recommend_overflow' ||
    input.decision.action === 'reserve_near_entrance'
      ? null
      : chooseRecommendedSpot(
          PARKING_SPOTS,
          baseStates,
          actionIdByCommand[input.decision.action],
        )
  const spotStates = getSpotStates(
    PARKING_SPOTS,
    main.available,
    input.slot,
    recommendedSpot,
    reservedSpotIds,
  )
  const divertedVehicleCount =
    input.execution && input.execution.metrics.divertedVehicles > 0
      ? Math.min(3, Math.ceil(input.execution.metrics.divertedVehicles / 50))
      : 0
  const queuedVehicleCount =
    input.execution && input.execution.metrics.reservedSpotCount > 0
      ? Math.min(2, Math.ceil(input.execution.metrics.reservedSpotCount / 3))
      : 0
  const vehicles = Array.from({ length: 8 }, (_, index) => ({
    id: `vehicle:${input.slot}:${index}`,
    state:
      index < divertedVehicleCount
        ? ('diverted' as const)
        : index < divertedVehicleCount + queuedVehicleCount
          ? ('queued' as const)
          : ('approaching' as const),
    lotId: index < divertedVehicleCount ? 'P-02' : 'P-01',
    spotId: null,
    progress: (index / 8 + (input.slot % 8) / 8) % 1,
    sourceKind: 'simulated' as const,
  }))
  const queueLength = Math.max(
    0,
    Math.round(main.occupancyRatio * 8 + (input.execution?.metrics.estimatedQueueDelta ?? 0)),
  )

  return parseWithSchema(
    twinFrameSchema,
    {
      observed: input.state,
      projected,
      spotStates,
      recommendedSpot,
      decision,
      execution: input.execution ?? null,
      riskLevel:
        input.decision.action === 'recommend_overflow'
          ? 'alert'
          : input.decision.action === 'reserve_near_entrance'
            ? 'watch'
            : 'normal',
      vehicles,
      queueLength,
    },
    'twin frame',
  )
}

export function applyDecision(
  input: TwinFrameInput,
  now: () => string = () => new Date().toISOString(),
): TwinTransition {
  const before = input.state
  const after = structuredClone(before)
  const mainBefore = getLot(before, 'P-01')
  const northBefore = getLot(before, 'P-02')
  let divertedVehicles = 0
  let reservedSpotCount = 0
  let estimatedQueueDelta = 0
  let status: ExecutionFeedback['status'] = 'noop'
  let message = 'No state-changing action was required.'

  if (input.decision.action === 'recommend_overflow') {
    const requested = input.decision.parameters.divertedVehicles ?? 0
    divertedVehicles = Math.min(requested, northBefore.available)
    if (requested <= 0) {
      message = 'No diversion volume was generated from the forecast.'
    } else if (northBefore.available <= 0) {
      message = 'Overflow response was requested, but P-02 has no available capacity.'
    } else if (divertedVehicles > 0) {
      updateLot(after, 'P-01', {
        occupied: mainBefore.occupied - divertedVehicles,
        available: mainBefore.available + divertedVehicles,
        occupancyRatio:
          (mainBefore.occupied - divertedVehicles) / mainBefore.capacity,
        provenance: {
          source: 'ParkFlow counterfactual execution',
          sourceKind: 'simulated',
          observedAt: before.asOf,
          qualityFlags: ['counterfactual_execution', 'does_not_modify_history'],
          note: 'Projected P-01 state after diversion; observed history is unchanged.',
        },
      })
      updateLot(after, 'P-02', {
        occupied: northBefore.occupied + divertedVehicles,
        available: northBefore.available - divertedVehicles,
        occupancyRatio:
          (northBefore.occupied + divertedVehicles) / northBefore.capacity,
        provenance: {
          source: 'ParkFlow counterfactual execution',
          sourceKind: 'simulated',
          observedAt: before.asOf,
          qualityFlags: ['counterfactual_execution'],
          note: 'Projected P-02 state after simulated diversion.',
        },
      })
      estimatedQueueDelta = -Math.round(divertedVehicles * 0.05)
      status = 'executed'
      message =
        divertedVehicles < requested
          ? `Simulated diversion of ${divertedVehicles} of ${requested} requested vehicles to P-02; P-02 capacity limited the response.`
          : `Simulated diversion of ${divertedVehicles} vehicles to P-02; P-01 history was not modified.`
    }
  } else if (input.decision.action === 'reserve_near_entrance') {
    const baseStates = getSpotStates(
      PARKING_SPOTS,
      mainBefore.available,
      input.slot,
      null,
    )
    const requested = input.decision.parameters.reservedSpotCount ?? 0
    const reservedSpotIds = chooseReservedSpots(baseStates, requested)
    reservedSpotCount = reservedSpotIds.length
    if (reservedSpotCount > 0) {
      status = 'executed'
      estimatedQueueDelta = -2
      message = `Reserved ${reservedSpotCount} representative near-entrance spaces in the simulated twin.`
    } else {
      message = 'Reservation response was requested, but no representative spaces are available.'
    }
  } else if (input.decision.action === 'divert_north') {
    status = 'executed'
    estimatedQueueDelta = -3
    message = 'Applied a simulated north-entrance routing adjustment; capacity state is unchanged.'
  }

  after.stateId = `${before.stateId}:after:${input.decision.commandId}`
  const mainAfter = getLot(after, 'P-01')
  const northAfter = getLot(after, 'P-02')
  const feedback = parseWithSchema(
    executionFeedbackSchema,
    {
      feedbackId: `feedback:${input.decision.commandId}`,
      commandId: input.decision.commandId,
      status,
      executedAt: now(),
      sourceKind: 'simulated',
      before,
      after,
      metrics: {
        divertedVehicles,
        reservedSpotCount,
        p01ProjectedOccupancy: mainAfter.occupancyRatio,
        p02ProjectedOccupancy: northAfter.occupancyRatio,
        estimatedQueueDelta,
      },
      message,
    },
    'execution feedback',
  )

  return {
    frame: buildTwinFrame({ ...input, execution: feedback }),
    feedback,
  }
}

function getLot(state: ParkingNetworkState, lotId: string): ParkingLotState {
  const lot = state.lots.find((candidate) => candidate.lotId === lotId)
  if (!lot) throw new Error(`Parking network state is missing ${lotId}`)
  return lot
}

function updateLot(
  state: ParkingNetworkState,
  lotId: string,
  update: Partial<ParkingLotState>,
): void {
  const index = state.lots.findIndex((lot) => lot.lotId === lotId)
  if (index < 0) throw new Error(`Parking network state is missing ${lotId}`)
  state.lots[index] = { ...state.lots[index], ...update }
}

function chooseReservedSpots(states: ReturnType<typeof getSpotStates>, count: number): number[] {
  const candidates = PARKING_SPOTS.filter(
    (spot) => states[spot.id] === 'available',
  ).sort(sortByEntranceDistance)
  return candidates.slice(0, Math.max(0, count)).map((spot) => spot.id)
}

function sortByEntranceDistance(a: ParkingSpot, b: ParkingSpot): number {
  const rowDistance = b.row - a.row
  if (rowDistance !== 0) return rowDistance
  return Math.abs(a.col - 5.5) - Math.abs(b.col - 5.5)
}
