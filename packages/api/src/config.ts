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
  /** How long a visit may wait for more printers to finish (`PB_VISIT_TOLERANCE_MIN`, spec 4.3.4). */
  visitToleranceMin: number;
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

  // An empty value means unset, as for PB_WEB_DIST; Number('') would be 0.
  const toleranceText = env.PB_VISIT_TOLERANCE_MIN ?? '';
  const visitToleranceMin = toleranceText === '' ? 20 : Number(toleranceText);
  if (!Number.isInteger(visitToleranceMin) || visitToleranceMin < 0 || visitToleranceMin > 240)
    problems.push(
      `PB_VISIT_TOLERANCE_MIN must be 0-240 minutes, got ${env.PB_VISIT_TOLERANCE_MIN}`,
    );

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
    visitToleranceMin,
  };
}
