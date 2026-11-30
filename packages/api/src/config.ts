import { isAbsolute } from 'node:path';
import { isPublicUrl } from '@plastic-barrel/core';
import { secretKeyFromEnv } from '@plastic-barrel/db';
import { parseTrustedProxies } from './trusted-proxies.ts';

export interface ServerConfig {
  databaseUrl: string;
  secretKey: Buffer;
  port: number;
  host: string;
  cookieSecure: boolean;
  bootstrapAdmin: { username: string; password: string } | null;
  /** The built web app to serve (`PB_WEB_DIST`), or null for the default location. */
  webDist: string | null;
  /**
   * A local Orca Slicer `resources/profiles` folder to import printer models from
   * (`PB_ORCA_PROFILES_DIR`), for farms without internet access; null reads Orca's GitHub releases.
   */
  orcaProfilesDir: string | null;
  /** The folder of the `disk` file backend (`PB_FILES_DIR`), holding `blobs/` and `tmp/`. */
  filesDir: string;
  /**
   * The internal location a front proxy sends stored files from (`PB_FILES_ACCEL_PREFIX`, such as
   * `/_files/`), or null when the server sends the bytes itself.
   */
  filesAccelPrefix: string | null;
  /**
   * Whether a light may be driven over HTTP at any address, not only in private networks
   * (`PB_ALLOW_PUBLIC_LIGHT_ADDRESSES=true`; camera light spec, section 8).
   */
  allowPublicLightAddresses: boolean;
  /**
   * The proxies whose `X-Forwarded-For` names the client (`PB_TRUSTED_PROXIES`, comma-separated
   * addresses, CIDR ranges or host names); empty trusts none, so the client is the connection's peer.
   */
  trustedProxies: string[];
  /**
   * How long a start waits for another copy's migrations, in minutes (`PB_MIGRATION_LOCK_WAIT_MIN`,
   * 10 when unset; spec 9.3).
   */
  migrationLockWaitMin: number;
  /**
   * The commit the image was built from (`PB_COMMIT`, set by the image build), shown in the health
   * view and the log export; null when not given.
   */
  commit: string | null;
  /**
   * The address people open the farm at (`PB_WEB_URL`), without a trailing slash; null when unset.
   * When set it is the farm's public address, and the "Public address" setting cannot change it.
   */
  publicUrl: string | null;
}

/** How long a start waits for another copy's migrations when `PB_MIGRATION_LOCK_WAIT_MIN` is unset. */
const MIGRATION_LOCK_WAIT_MIN = 10;

/**
 * Bootstrap settings from the environment (spec 9.4). Everything else lives in the database.
 * All problems are reported together, so a broken deployment needs one round trip to fix.
 */
export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const problems: string[] = [];
  const databaseUrl = env.DATABASE_URL ?? '';
  if (databaseUrl === '') problems.push('DATABASE_URL is not set');

  let secretKey: Buffer = Buffer.alloc(0);
  try {
    secretKey = secretKeyFromEnv(env);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : 'PB_SECRET_KEY is invalid');
  }

  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    problems.push(`PORT must be 1-65535, got ${env.PORT}`);

  const admin = env.PB_BOOTSTRAP_ADMIN ?? '';
  const password = env.PB_BOOTSTRAP_PASSWORD ?? '';
  if ((admin === '') !== (password === '')) {
    problems.push('Set both PB_BOOTSTRAP_ADMIN and PB_BOOTSTRAP_PASSWORD, or neither');
  } else if (password !== '' && password.length < 8) {
    problems.push('PB_BOOTSTRAP_PASSWORD must have at least 8 characters');
  }

  const filesDir = env.PB_FILES_DIR ?? '';
  if (filesDir === '') {
    problems.push(
      'PB_FILES_DIR is not set: point it at the folder for stored files, such as a mounted volume',
    );
  } else if (!isAbsolute(filesDir)) {
    // A relative folder follows the working directory, so another start can miss the files.
    problems.push(`PB_FILES_DIR must be an absolute path, got ${filesDir}`);
  }
  const accelPrefix = env.PB_FILES_ACCEL_PREFIX ?? '';
  if (accelPrefix !== '' && !(accelPrefix.startsWith('/') && accelPrefix.endsWith('/'))) {
    problems.push('PB_FILES_ACCEL_PREFIX must start and end with "/", such as /_files/');
  }

  const trustedProxies = parseTrustedProxies(env.PB_TRUSTED_PROXIES);
  problems.push(...trustedProxies.problems);

  const lockWait = env.PB_MIGRATION_LOCK_WAIT_MIN ?? '';
  const migrationLockWaitMin = lockWait === '' ? MIGRATION_LOCK_WAIT_MIN : Number(lockWait);
  if (!/^\d*$/.test(lockWait) || migrationLockWaitMin < 1 || migrationLockWaitMin > 1440) {
    problems.push(
      `PB_MIGRATION_LOCK_WAIT_MIN must be a whole number of minutes from 1 to 1440, got ${lockWait}`,
    );
  }

  const publicUrl = (env.PB_WEB_URL ?? '').trim().replace(/\/+$/, '');
  if (!isPublicUrl(publicUrl)) {
    problems.push(
      `PB_WEB_URL must be a whole address with http:// or https://, such as https://farm.catfarm.example, got ${publicUrl}`,
    );
  }

  if (problems.length > 0) {
    throw new Error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  }
  return {
    databaseUrl,
    secretKey,
    port,
    host: env.HOST ?? '0.0.0.0',
    cookieSecure: env.PB_COOKIE_SECURE === 'true',
    bootstrapAdmin: admin === '' ? null : { username: admin, password },
    webDist: env.PB_WEB_DIST === undefined || env.PB_WEB_DIST === '' ? null : env.PB_WEB_DIST,
    orcaProfilesDir:
      env.PB_ORCA_PROFILES_DIR === undefined || env.PB_ORCA_PROFILES_DIR === ''
        ? null
        : env.PB_ORCA_PROFILES_DIR,
    filesDir,
    filesAccelPrefix: accelPrefix === '' ? null : accelPrefix,
    allowPublicLightAddresses: env.PB_ALLOW_PUBLIC_LIGHT_ADDRESSES === 'true',
    trustedProxies: trustedProxies.entries,
    migrationLockWaitMin,
    commit: (env.PB_COMMIT ?? '').trim() || null,
    publicUrl: publicUrl === '' ? null : publicUrl,
  };
}

/** Variables earlier versions read that a setting has replaced (ADR 0011), with that setting. */
const REPLACED: Record<string, string> = {
  PB_VISIT_TOLERANCE_MIN: 'the visit tolerance (visitToleranceMin)',
};

/** Variables earlier versions read that nothing replaces, with what holds now. */
const REMOVED: Record<string, string> = {
  PB_PRINT_WRITE_HOSTS: 'the server may write to every printer it manages',
};

/**
 * One warning for each replaced or removed variable that is still set, so an upgraded deployment
 * learns why its value no longer applies. The server logs them once at startup.
 */
export function replacedVariableWarnings(env: NodeJS.ProcessEnv): string[] {
  const replaced = Object.entries(REPLACED)
    .filter(([name]) => env[name] !== undefined)
    .map(([name, setting]) => `${name} is no longer read: set ${setting} in Farm settings instead`);
  const removed = Object.entries(REMOVED)
    .filter(([name]) => env[name] !== undefined)
    .map(([name, now]) => `${name} is no longer read: ${now}`);
  return [...replaced, ...removed];
}
