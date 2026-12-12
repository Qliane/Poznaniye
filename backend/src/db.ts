import fs from 'node:fs';
import path from 'node:path';
import { Pool, PoolConfig } from 'pg';

const baseConfig: PoolConfig = {
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? 'postgres',
  password: process.env.DB_PASSWORD ?? '1',
  max: 10,
};

async function connectWithFallback(): Promise<Pool> {
  const users = [
    process.env.DB_USER ?? 'poznaniye',
    ...(process.env.DB_USER === 'postgres' ? [] : ['postgres']),
  ];
  let lastError: unknown;
  for (const user of users) {
    const pool = new Pool({ ...baseConfig, user });
    try {
      const client = await pool.connect();
      client.release();
      console.info(`PostgreSQL connected as "${user}"`);
      return pool;
    } catch (error) {
      lastError = error;
      await pool.end();
      console.warn(`PostgreSQL connection failed for "${user}"`);
    }
  }
  throw lastError;
}

export const poolPromise = connectWithFallback();

export async function initializeDatabase(): Promise<void> {
  const pool = await poolPromise;
  const schemaPath = path.resolve(process.cwd(), 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(schema);
}

export async function query<T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
) {
  const pool = await poolPromise;
  return pool.query<T>(text, values);
}
