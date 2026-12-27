import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectRoot } from '../config.js';
import { closePool, withTransaction } from './pool.js';

const migrationsDir = path.join(projectRoot, 'server', 'src', 'db', 'migrations');

export async function runMigrations(): Promise<string[]> {
  await withTransaction(async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  });

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied: string[] = [];

  for (const filename of files) {
    const existing = await withTransaction(async (client) =>
      client.query<{ filename: string }>('SELECT filename FROM schema_migrations WHERE filename = $1', [
        filename,
      ]),
    );
    if (existing.rowCount && existing.rowCount > 0) continue;

    const sql = readFileSync(path.join(migrationsDir, filename), 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename]);
    });
    applied.push(filename);
  }
  return applied;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then((applied) => {
      console.log('Migrations applied:', applied.length ? applied.join(', ') : 'none (already current)');
      return closePool();
    })
    .catch(async (error) => {
      console.error(error);
      await closePool();
      process.exitCode = 1;
    });
}
