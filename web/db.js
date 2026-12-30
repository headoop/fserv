import os from 'node:os';
import pg from 'pg';

// Dates stay plain YYYY-MM-DD strings (no time zone shifts); bigint ids fit into JS numbers.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export function createPool(overrides = {}) {
  const pool = new pg.Pool({
    host: process.env.PGHOST || '/run/postgresql',
    database: process.env.PGDATABASE || 'familien',
    user: process.env.PGUSER || os.userInfo().username,
    // JIT compilation costs far more than it saves on these small custody queries.
    options: '-c search_path=familie,public -c datestyle=ISO -c jit=off',
    max: 5,
    ...overrides,
  });
  // An idle connection may drop (e.g. database restart); the pool reconnects on demand.
  pool.on('error', (err) => console.error('Database connection lost:', err.message));
  return pool;
}

/** Runs fn inside one transaction and rolls back on any error. */
export async function transaction(pool, fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}
