import { createPool } from './db.js'

let pool

export function createNeonReadHandler(read) {
  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET')
      return response.status(405).json({ error: 'Method not allowed' })
    }
    if (!process.env.DATABASE_URL) {
      return response.status(503).json({ error: 'Neon is not configured' })
    }

    try {
      pool ??= createPool()
      const result = await read(pool)
      return response.status(200).json(result)
    } catch (error) {
      console.error('ParkFlow Neon read failed', error?.code ?? error?.name)
      return response.status(503).json({ error: 'Neon data is unavailable' })
    }
  }
}
