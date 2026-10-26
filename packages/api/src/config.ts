import { secretKeyFromEnv } from '@plastic-barrel/db';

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
}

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
  };
}

/** Variables earlier versions read that a setting has replaced (ADR 0011), with that setting. */
const REPLACED: Record<string, string> = {
  PB_VISIT_TOLERANCE_MIN: 'the visit tolerance (visitToleranceMin)',
};

/**
 * One warning for each replaced variable that is still set, so an upgraded deployment learns why
 * its value no longer applies. The server logs them once at startup.
 */
export function replacedVariableWarnings(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(REPLACED)
    .filter(([name]) => env[name] !== undefined)
    .map(([name, setting]) => `${name} is no longer read: set ${setting} in Farm settings instead`);
}
