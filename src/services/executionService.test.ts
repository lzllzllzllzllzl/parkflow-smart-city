import { describe, expect, it } from 'vitest'
import { decisionContextSchema } from '../domain/parkflow'
import { testForecast, testNetworkState } from '../test/parkflowFixtures'
import { ThresholdDecisionPolicy } from './decisionService'
import { persistExecution } from './executionService'
import { applyDecision } from './twinSimulator'

function executionFixture() {
  const decision = new ThresholdDecisionPolicy(() => '2017-06-26T12:00:00Z').decide(
    decisionContextSchema.parse({ state: testNetworkState, forecast: testForecast }),
  )
  const { feedback } = applyDecision({ state: testNetworkState, slot: 48, decision })
  return { decision, feedback }
}

describe('Execution persistence', () => {
  it('persists forecast, command, and feedback in order', async () => {
    const { decision, feedback } = executionFixture()
    const calls: string[] = []
    const fetcher: typeof fetch = async (input, init) => {
      calls.push(String(input))
      expect(init?.method).toBe('POST')
      return new Response(JSON.stringify({ id: `id-${calls.length}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const result = await persistExecution('/api', testForecast, decision, feedback, fetcher)

    expect(result.status).toBe('persisted')
    expect(calls).toEqual([
      '/api/parkflow/forecasts',
      '/api/parkflow/decisions',
      '/api/parkflow/feedback',
    ])
    expect(result.commandId).toBe('id-2')
    expect(result.feedbackId).toBe('id-3')
  })

  it('skips persistence when no API is configured', async () => {
    const { decision, feedback } = executionFixture()
    const result = await persistExecution(undefined, testForecast, decision, feedback)
    expect(result.status).toBe('skipped')
  })

  it('reports persistence failures without hiding them', async () => {
    const { decision, feedback } = executionFixture()
    const fetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'db down' }), { status: 500 })
    const result = await persistExecution('/api', testForecast, decision, feedback, fetcher)
    expect(result.status).toBe('failed')
    expect(result.error).toMatch(/500/)
  })
})
