/** How a channel extension reaches the core. */
export interface ApiConfig {
  /** The core's HTTP address without a trailing slash. */
  apiUrl: string;
  /** An API token (`pb_…`) with the permissions the extension needs. */
  apiToken: string;
}

/**
 * Reads `PB_API_URL` and `PB_API_TOKEN` from the environment, adding what is wrong to `problems`
 * so an extension can report all of its problems together. `permissions` names what the token
 * needs, for the message. The token itself never appears in a problem.
 */
export function readApiConfig(
  env: NodeJS.ProcessEnv,
  problems: string[],
  permissions: string,
): ApiConfig {
  const apiUrl = (env.PB_API_URL ?? '').replace(/\/+$/, '');
  if (apiUrl === '')
    problems.push("PB_API_URL is not set: the server's address, such as http://127.0.0.1:18080");
  else if (!/^https?:\/\//.test(apiUrl))
    problems.push(`PB_API_URL must start with http:// or https://, got ${apiUrl}`);

  const apiToken = env.PB_API_TOKEN ?? '';
  if (apiToken === '')
    problems.push(
      `PB_API_TOKEN is not set: an API token (pb_…) with ${permissions}, created by an admin on ` +
        'the Tokens tab of Your account',
    );
  else if (!apiToken.startsWith('pb_')) problems.push('PB_API_TOKEN must be a pb_… API token');

  return { apiUrl, apiToken };
}

/**
 * An optional `http(s)://` address from the environment without its trailing slash; null when the
 * variable is empty. A value that is not one goes to `problems`.
 */
export function readOptionalUrl(
  env: NodeJS.ProcessEnv,
  name: string,
  problems: string[],
): string | null {
  const value = (env[name] ?? '').replace(/\/+$/, '');
  if (value === '') return null;
  if (!/^https?:\/\//.test(value))
    problems.push(`${name} must start with http:// or https://, got ${value}`);
  return value;
}

/** The part of the core's client `farmPublicUrl` needs. */
interface SettingsReader {
  GET(path: '/api/settings'): Promise<{ data?: { farm: { publicUrl: string } } | undefined }>;
}

/**
 * The farm's public address as the server reports it (its `PB_WEB_URL`, else the "Public address"
 * farm setting), without a trailing slash; null while the farm has none. Links in messages go there.
 */
export async function farmPublicUrl(client: SettingsReader): Promise<string | null> {
  const { data } = await client.GET('/api/settings');
  if (data === undefined) throw new Error('Could not load settings');
  const value = data.farm.publicUrl.replace(/\/+$/, '');
  return value === '' ? null : value;
}
