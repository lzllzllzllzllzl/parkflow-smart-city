import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPool } from './db.js'

const migrationDir = join(dirname(fileURLToPath(import.meta.url)), '../db/migrations')
const pool = createPool()
const client = await pool.connect()

try {
  await client.query('BEGIN')
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)

  const files = (await readdir(migrationDir))
    .filter((name) => name.endsWith('.sql'))
    .sort()

  for (const file of files) {
    const version = file.replace(/\.sql$/, '')
    const existing = await client.query(
      'SELECT version FROM schema_migrations WHERE version = $1',
      [version],
    )
    if (existing.rowCount) {
      console.log(`Skipping ${version}`)
      continue
    }
    const sql = await readFile(join(migrationDir, file), 'utf8')
    await client.query(sql)
    await client.query(
      'INSERT INTO schema_migrations (version) VALUES ($1)',
      [version],
    )
    console.log(`Applied ${version}`)
  }

  await client.query('COMMIT')
} catch (error) {
  await client.query('ROLLBACK')
  throw error
} finally {
  client.release()
  await pool.end()
}
