import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sqlFile = (name) => fileURLToPath(new URL(`../../${name}`, import.meta.url));

/**
 * Starts a throwaway PostgreSQL cluster reachable only through a socket in a private
 * temporary directory, so tests can never touch the real database.
 */
export function startCluster() {
  const dir = mkdtempSync(join(tmpdir(), 'fserv-test-'));
  const data = join(dir, 'data');
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  run('initdb', ['-D', data, '-U', 'test', '-A', 'trust', '-E', 'UTF8', '--locale=C.UTF-8', '--no-sync']);
  run('pg_ctl', ['-D', data, '-w', '-l', join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses= -F`, 'start']);

  const connection = (database) => ({ host: dir, port: 5432, user: 'test', password: '', database });
  const psql = (database, ...args) =>
    run('psql', ['-X', '-q', '-h', dir, '-p', '5432', '-U', 'test', '-v', 'ON_ERROR_STOP=1', '-d', database, ...args]);
  return {
    connection,
    // oldData: SQL run before schema_abteilungen.sql, to simulate a database that already has files.
    createDatabase(name, oldData) {
      psql('postgres', '-c', `CREATE DATABASE ${name}`);
      psql(name, '-f', sqlFile('schema_personen.sql'));
      psql(name, '-f', sqlFile('funktionen_personen.sql'));
      psql(name, '-f', sqlFile('schema_akten.sql'));
      if (oldData) psql(name, '-c', oldData);
      psql(name, '-f', sqlFile('schema_abteilungen.sql'));
    },
    runExamples: (name) => psql(name, '-f', sqlFile('befehle_personen.sql')),
    stop() {
      run('pg_ctl', ['-D', data, '-w', '-m', 'immediate', 'stop']);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
