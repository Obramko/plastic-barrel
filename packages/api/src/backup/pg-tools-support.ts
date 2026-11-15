/**
 * Test support for backups: `pg_dump` and `pg_restore` of PostgreSQL 18 for tests that run them.
 */
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PgTools {
  /** The environment to run the tools in. */
  env: NodeJS.ProcessEnv;
  remove: () => Promise<void>;
}

/**
 * `pg_dump` and `pg_restore` of PostgreSQL 18: the machine's own when they are new enough, else
 * the ones of the `postgres:18` image the development database runs, behind scripts on `PATH`.
 */
export async function pgTools(): Promise<PgTools> {
  const version = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' });
  const major = Number(/(\d+)\./.exec(version.stdout ?? '')?.[1] ?? 0);
  if (major >= 18) return { env: process.env, remove: async () => {} };
  const bin = await mkdtemp(join(tmpdir(), 'pb-pg-tools-'));
  const user = `${process.getuid?.()}:${process.getgid?.()}`;
  for (const tool of ['pg_dump', 'pg_restore']) {
    const script = join(bin, tool);
    await writeFile(
      script,
      `#!/bin/sh\nexec docker run --rm -i --network host --user ${user} -e PGPASSWORD -v ${tmpdir()}:${tmpdir()} postgres:18 ${tool} "$@"\n`,
    );
    await chmod(script, 0o755);
  }
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    remove: () => rm(bin, { recursive: true, force: true }),
  };
}
