import Fastify from 'fastify'
import { createPool } from './db.js'
import {
  getBootstrap,
  getDates,
  getEtlRuns,
  getLots,
  getQuality,
  getState,
  insertDecision,
  insertFeedback,
  insertForecast,
} from './repository.js'

const app = Fastify({ logger: true })
const pool = createPool()

app.get('/api/health', async () => {
  await pool.query('SELECT 1')
  return { status: 'ok', database: 'neon' }
})

app.get('/api/lots', async () => ({ lots: await getLots(pool) }))

app.get('/api/parkflow/bootstrap', async () => getBootstrap(pool))

app.get('/api/parkflow/dates', async () => ({ dates: await getDates(pool) }))

app.get('/api/parkflow/state', async (request, reply) => {
  const at = request.query?.at
  if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(at)) {
    return reply.code(400).send({ error: 'at must be a naive local timestamp' })
  }
  const scenario = request.query?.scenario ?? 'clear'
  return getState(pool, at, scenario)
})

app.get('/api/parkflow/quality', async () => ({ quality: await getQuality(pool) }))

app.get('/api/parkflow/etl-runs', async () => ({ runs: await getEtlRuns(pool) }))

app.post('/api/parkflow/forecasts', async (request, reply) => {
  const forecast = request.body
  if (!forecast?.lotId || !forecast?.originTime || !forecast?.targetTime) {
    return reply.code(400).send({ error: 'lotId, originTime and targetTime are required' })
  }
  const id = await insertForecast(pool, forecast)
  return { id }
})

app.post('/api/parkflow/decisions', async (request, reply) => {
  const { command, forecastId } = request.body ?? {}
  if (!command?.policyId || !command?.action || !forecastId) {
    return reply.code(400).send({ error: 'command and forecastId are required' })
  }
  const id = await insertDecision(pool, command, forecastId)
  return { id }
})

app.post('/api/parkflow/feedback', async (request, reply) => {
  const { feedback, commandId } = request.body ?? {}
  if (!feedback?.commandId || !feedback?.status || !commandId) {
    return reply.code(400).send({ error: 'feedback and commandId are required' })
  }
  const id = await insertFeedback(pool, feedback, commandId)
  return { id }
})

app.setErrorHandler((error, request, reply) => {
  if (error.statusCode) {
    return reply.code(error.statusCode).send({ error: error.message })
  }
  request.log.error(error)
  return reply.code(500).send({ error: 'ParkFlow data service is unavailable' })
})

const port = Number(process.env.PORT ?? 8787)
await app.listen({ host: '127.0.0.1', port })

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close()
    await pool.end()
    process.exit(0)
  })
}
