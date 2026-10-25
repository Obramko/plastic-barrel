import { type Generated, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

export interface PrintersTable {
  id: Generated<string>;
  name: string;
  adapter: string;
  base_url: string;
  api_key_encrypted: string | null;
  tags: Generated<string[]>;
  grid_x: number | null;
  grid_y: number | null;
  mode: Generated<string>;
  needs_check_reason: string | null;
  ever_connected: Generated<boolean>;
  plate_cleared: Generated<boolean>;
  last_job_state: string | null;
  last_klippy: string | null;
  created_at: Generated<Date>;
}

export interface Database {
  printers: PrintersTable;
}

export function createDatabase(connectionString: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  });
}
