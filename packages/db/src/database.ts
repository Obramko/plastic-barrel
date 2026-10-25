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

export interface UsersTable {
  id: Generated<string>;
  username: string;
  password_hash: string;
  created_at: Generated<Date>;
}

export interface RolesTable {
  name: string;
  permissions: string[];
  builtin: Generated<boolean>;
}

export interface UserRolesTable {
  user_id: string;
  role: string;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  expires_at: Date;
}

export interface ApiTokensTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  token_hash: string;
  permissions: string[];
  created_at: Date;
  last_used_at: Date | null;
}

export interface NotificationsTable {
  id: Generated<string>;
  kind: string;
  printer_id: string | null;
  printer_name: string;
  created_at: Date;
  read_at: Date | null;
}

export interface SystemStateTable {
  key: string;
  value: unknown;
}

export interface ChannelLinkCodesTable {
  code_hash: string;
  user_id: string;
  channel: string;
  expires_at: Date;
}

export interface ChannelLinksTable {
  channel: string;
  address: string;
  user_id: string;
  locale: string | null;
  created_at: Date;
}

export interface Database {
  printers: PrintersTable;
  users: UsersTable;
  roles: RolesTable;
  user_roles: UserRolesTable;
  sessions: SessionsTable;
  api_tokens: ApiTokensTable;
  notifications: NotificationsTable;
  system_state: SystemStateTable;
  channel_link_codes: ChannelLinkCodesTable;
  channel_links: ChannelLinksTable;
}

export function createDatabase(connectionString: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  });
}
