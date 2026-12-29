import { describe, expect, it } from 'vitest'
import { decisionContextSchema, type DecisionCommand } from '../domain/parkflow'
import { testForecast, testNetworkState } from '../test/parkflowFixtures'
import { ThresholdDecisionPolicy } from './decisionService'
import { applyDecision, buildTwinFrame } from './twinSimulator'

const policy = new ThresholdDecisionPolicy(() => '2017-06-26T12:00:00Z')

function commandFor(forecast = testForecast): DecisionCommand {
  return policy.decide(
    decisionContextSchema.parse({ state: testNetworkState, forecast }),
  )
}

describe('TwinSimulator', () => {
  it('builds a pre-execution frame without mutating observed state', () => {
    const frame = buildTwinFrame({
      state: testNetworkState,
      slot: 48,
      decision: commandFor(),
    })

    expect(frame.execution).toBeNull()
    expect(frame.projected.stateId).toBe(testNetworkState.stateId)
    expect(frame.observed).toEqual(testNetworkState)
    expect(frame.riskLevel).toBe('alert')
  })

  it('executes overflow as a counterfactual state change and preserves history', () => {
    const before = structuredClone(testNetworkState)
    const decision = commandFor()
    const { frame, feedback } = applyDecision(
      { state: before, slot: 48, decision },
      () => '2017-06-26T12:01:00Z',
    )

    const mainBefore = before.lots.find((lot) => lot.lotId === 'P-01')!
    const northBefore = before.lots.find((lot) => lot.lotId === 'P-02')!
    const mainAfter = feedback.after.lots.find((lot) => lot.lotId === 'P-01')!
    const northAfter = feedback.after.lots.find((lot) => lot.lotId === 'P-02')!

    expect(feedback.status).toBe('executed')
    expect(feedback.sourceKind).toBe('simulated')
    expect(feedback.metrics.divertedVehicles).toBeGreaterThan(0)
    expect(northAfter.available).toBe(
      northBefore.available - feedback.metrics.divertedVehicles,
    )
    expect(mainAfter.available).toBe(
      mainBefore.available + feedback.metrics.divertedVehicles,
    )
    expect(mainAfter.provenance.sourceKind).toBe('simulated')
    expect(frame.observed.lots).toEqual(before.lots)
    expect(frame.execution?.commandId).toBe(decision.commandId)
    expect(frame.vehicles.some((vehicle) => vehicle.state === 'diverted')).toBe(true)
  })

  it('reserves representative spaces without changing aggregate capacity', () => {
    const decision = commandFor({
      ...testForecast,
      occupancyRatio: 0.88,
      riskLevel: 'watch',
      alert: false,
    })
    const { frame, feedback } = applyDecision({
      state: testNetworkState,
      slot: 48,
      decision,
    })

    expect(feedback.status).toBe('executed')
    expect(feedback.metrics.reservedSpotCount).toBe(6)
    expect(frame.spotStates.filter((state) => state === 'reserved')).toHaveLength(6)
    expect(frame.vehicles.some((vehicle) => vehicle.state === 'queued')).toBe(true)
    expect(frame.queueLength).toBeGreaterThan(0)
    expect(feedback.after.lots.map((lot) => lot.available)).toEqual(
      testNetworkState.lots.map((lot) => lot.available),
    )
  })

  it('returns a no-op when no intervention is required', () => {
    const decision = commandFor({
      ...testForecast,
      occupancyRatio: 0.7,
      intervals: {
        ...testForecast.intervals,
        level90: { lower: 0.62, upper: 0.8 },
      },
      riskLevel: 'normal',
      alert: false,
    })
    const { feedback } = applyDecision({
      state: testNetworkState,
      slot: 48,
      decision,
    })

    expect(feedback.status).toBe('noop')
    expect(feedback.metrics.divertedVehicles).toBe(0)
    expect(feedback.metrics.reservedSpotCount).toBe(0)
  })

  it('does not report P-02 capacity failure when the forecast generated zero diversion', () => {
    const state = structuredClone(testNetworkState)
    const north = state.lots.find((lot) => lot.lotId === 'P-02')!
    north.available = 597
    north.occupied = north.capacity - 597
    north.occupancyRatio = north.occupied / north.capacity
    const decision: DecisionCommand = {
      ...commandFor(),
      parameters: { divertedVehicles: 0, routeTargetLotId: 'P-02' },
    }

    const { feedback } = applyDecision({ state, slot: 48, decision })

    expect(feedback.status).toBe('noop')
    expect(feedback.metrics.divertedVehicles).toBe(0)
    expect(feedback.message).toMatch(/No diversion volume/)
    expect(feedback.message).not.toMatch(/no available capacity/)
  })

  it('reports capacity-limited diversion when P-02 cannot absorb the full request', () => {
    const state = structuredClone(testNetworkState)
    const north = state.lots.find((lot) => lot.lotId === 'P-02')!
    north.available = 597
    north.occupied = north.capacity - 597
    north.occupancyRatio = north.occupied / north.capacity
    const decision: DecisionCommand = {
      ...commandFor(),
      parameters: { divertedVehicles: 1000, routeTargetLotId: 'P-02' },
    }

    const { feedback } = applyDecision({ state, slot: 48, decision })

    expect(feedback.status).toBe('executed')
    expect(feedback.metrics.divertedVehicles).toBe(597)
    expect(feedback.message).toMatch(/capacity limited/)
  })

  it('does not divert vehicles when P-02 is full', () => {
    const state = structuredClone(testNetworkState)
    const north = state.lots.find((lot) => lot.lotId === 'P-02')!
    north.available = 0
    north.occupied = north.capacity
    north.occupancyRatio = 1

    const { feedback } = applyDecision({
      state,
      slot: 48,
      decision: commandFor(),
    })

    expect(feedback.status).toBe('noop')
    expect(feedback.metrics.divertedVehicles).toBe(0)
    expect(feedback.message).toMatch(/no available capacity/)
  })
})
