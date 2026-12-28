/**
 * Drizzle-kit migration configuration
 * Connects to the PostgreSQL database defined in env.ts
 */

import 'dotenv/config'
import { execSync } from 'child_process'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { EnvConfig } from './src/config/env'

const config = EnvConfig

const pool = new Pool({
  connectionString: config.DATABASE_URL,
})

const main = async () => {
  try {
    await pool.connect()

    // Run drizzle-kit push to generate migrations
    // or use: npx drizzle-kit generate
    console.log('Database connected successfully')

    // Example: Create extension tables if needed
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector')
    await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm')

    console.log('pgvector and pg_trgm extensions created')
  } catch (err) {
    console.error('Database connection failed:', err)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

main()