import pino from 'pino'
import { afterAll, describe, expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'
import { Database } from '../src/database.js'

const connectionString = process.env.TEST_DATABASE_URL
if (connectionString === undefined || connectionString === '') {
  throw new Error(
    'TEST_DATABASE_URL is required for integration tests; point it at an empty disposable Postgres 16+ database.',
  )
}

const database = new Database(
  loadConfig({
    DATABASE_URL: connectionString,
    SERVICE_DID: 'did:web:feed.example',
  }),
  pino({ enabled: false }),
)

afterAll(async () => {
  await database.close()
})

describe('Database against Postgres', () => {
  it('passes readiness capability checks and rejects writes from the service pool', async () => {
    await expect(database.checkCompatibility()).resolves.toEqual({
      compatible: true,
    })
    await expect(
      database.query('CREATE TABLE service_pool_write_probe (id integer)'),
    ).rejects.toThrow(/read-only/i)
  })
})
