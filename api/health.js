import { createNeonReadHandler } from '../server/neonReadApi.js'

export default createNeonReadHandler(async (pool) => {
  await pool.query('SELECT 1')
  return { status: 'ok', database: 'neon' }
})
