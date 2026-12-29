import type {
  DecisionCommand,
  ExecutionFeedback,
  ForecastResult,
} from '../domain/parkflow'

export interface ExecutionPersistenceResult {
  status: 'persisted' | 'skipped' | 'failed'
  forecastId?: string
  commandId?: string
  feedbackId?: string
  error?: string
}

export async function persistExecution(
  apiBaseUrl: string | undefined,
  forecast: ForecastResult,
  decision: DecisionCommand,
  feedback: ExecutionFeedback,
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<ExecutionPersistenceResult> {
  if (!apiBaseUrl) return { status: 'skipped', error: 'API base URL is not configured' }

  const base = apiBaseUrl.endsWith('/') ? apiBaseUrl.slice(0, -1) : apiBaseUrl
  const post = async (path: string, body: unknown) => {
    const response = await fetcher(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      throw new Error(`Persistence failed with HTTP ${response.status}`)
    }
    return (await response.json()) as { id: string }
  }

  try {
    const forecastRecord = await post('/parkflow/forecasts', forecast)
    const commandRecord = await post('/parkflow/decisions', {
      command: decision,
      forecastId: forecastRecord.id,
    })
    const feedbackRecord = await post('/parkflow/feedback', {
      feedback,
      commandId: commandRecord.id,
    })
    return {
      status: 'persisted',
      forecastId: forecastRecord.id,
      commandId: commandRecord.id,
      feedbackId: feedbackRecord.id,
    }
  } catch (error) {
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
