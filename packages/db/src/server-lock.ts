/**
 * The server lock: one running server per database (spec 5.1.2, ADR 0007). A PostgreSQL advisory
 * lock held on a connection of its own for the life of the process. PostgreSQL lets it go when that
 * session ends, so a server that crashed leaves nothing to clean up; advisory locks belong to one
 * database, so servers on different databases of one PostgreSQL do not see each other's.
 */
import pg from 'pg';

/** The advisory lock key of the server lock: "serv" in ASCII. The migration lock uses another key. */
export const SERVER_LOCK_KEY = 1_936_028_278;

/** How long a server waits between tries to take its lock again after the connection dropped. */
const RETRY_MS = 5000;

/** Another server holds the server lock of this database. */
export class ServerLockHeldError extends Error {
  /** The PostgreSQL process id of the session that holds the lock, when it could be read. */
  readonly holderPid: number | null;

  constructor(holderPid: number | null) {
    super(
      `Another server is running against this database: PostgreSQL process ${holderPid ?? 'unknown'} holds the server lock (PostgreSQL advisory lock ${SERVER_LOCK_KEY}). Stop the other server before you start this one; two servers would drive the same printers.`,
    );
    this.name = 'ServerLockHeldError';
    this.holderPid = holderPid;
  }
}

export interface ServerLockOptions {
  /**
   * Called when the lock is gone for good: the connection that held it dropped and another server
   * took the lock before this one could take it again. This server must stop then.
   */
  lost?: (error: ServerLockHeldError) => void;
  /** Called when the lock is taken again after its connection dropped, such as a database restart. */
  retaken?: () => void;
  /** Called on each failed try to connect again, before the next one. */
  retryFailed?: (error: Error) => void;
  /** How long to wait between tries to take the lock again; `RETRY_MS` by default. */
  retryMs?: number;
}

export interface ServerLock {
  /** Lets go of the lock and stops taking it again. */
  release(): Promise<void>;
}

/** The process id of the session that holds the server lock in the client's database, or null. */
async function lockHolder(client: pg.Client): Promise<number | null> {
  const { rows } = await client.query<{ pid: number }>(
    `select pid from pg_locks
     where locktype = 'advisory' and granted
       and database = (select oid from pg_database where datname = current_database())
       and classid = 0 and objid = $1 and objsubid = 1
     limit 1`,
    [SERVER_LOCK_KEY],
  );
  return rows[0]?.pid ?? null;
}

/**
 * Connects and tries the lock once. Resolves with the connected client that holds it; rejects with
 * `ServerLockHeldError` when another session holds it, or with the connection's error.
 */
async function tryLock(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString });
  // An error of an idle client is reported here; without a listener it would end the process.
  client.on('error', () => {});
  try {
    await client.connect();
    const { rows } = await client.query<{ taken: boolean }>(
      'select pg_try_advisory_lock($1) as taken',
      [SERVER_LOCK_KEY],
    );
    if (rows[0]?.taken !== true) throw new ServerLockHeldError(await lockHolder(client));
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
}

/**
 * Takes the server lock of the database, or rejects with `ServerLockHeldError` when another server
 * holds it. When the connection that holds it drops, takes it again on a new one; see `lost`.
 */
export async function takeServerLock(
  connectionString: string,
  options: ServerLockOptions = {},
): Promise<ServerLock> {
  const retryMs = options.retryMs ?? RETRY_MS;
  let client: pg.Client | null = null;
  let released = false;
  let timer: NodeJS.Timeout | null = null;

  const hold = (held: pg.Client) => {
    client = held;
    held.once('end', () => {
      if (released || client !== held) return;
      client = null;
      schedule();
    });
  };
  const schedule = () => {
    timer = setTimeout(retake, retryMs);
  };
  const retake = async () => {
    timer = null;
    if (released) return;
    let held: pg.Client;
    try {
      held = await tryLock(connectionString);
    } catch (error) {
      if (released) return;
      if (error instanceof ServerLockHeldError) {
        options.lost?.(error);
        return;
      }
      options.retryFailed?.(error as Error);
      schedule();
      return;
    }
    if (released) {
      await held.end().catch(() => {});
      return;
    }
    hold(held);
    options.retaken?.();
  };

  hold(await tryLock(connectionString));
  return {
    async release() {
      released = true;
      if (timer !== null) clearTimeout(timer);
      const held: pg.Client | null = client;
      client = null;
      // Ending the session lets go of the lock.
      await held?.end().catch(() => {});
    },
  };
}
