import type { paths } from '@plastic-barrel/sdk';

/** Whether this browser can use passkeys at all; it says no on a page without HTTPS as well. */
export function browserHasPasskeys(): boolean {
  return 'PublicKeyCredential' in window;
}

/**
 * Whether the device stopped before it made or used a passkey: the person closed its question, or
 * time ran out. Browsers do not say which.
 */
export function wasDismissed(failure: unknown): boolean {
  return (
    failure instanceof Error &&
    (failure.name === 'NotAllowedError' || failure.name === 'AbortError')
  );
}

// The browser's half of WebAuthn loads when someone first uses a passkey. The API describes the options
// only as WebAuthn's JSON, and its types know nothing of the `undefined` the library's allow.
const library = () => import('@simplewebauthn/browser');

type Body<Path extends '/api/me/passkeys' | '/api/auth/passkey'> =
  paths[Path]['post']['requestBody']['content']['application/json'];

/** Asks the device to make a passkey with the server's options. */
export async function makePasskey(
  options: object,
): Promise<Body<'/api/me/passkeys'>['credential']> {
  const { startRegistration } = await library();
  type Options = Parameters<typeof startRegistration>[0]['optionsJSON'];
  const made = await startRegistration({ optionsJSON: options as Options });
  return made as unknown as Body<'/api/me/passkeys'>['credential'];
}

/** Asks the device to sign the server's challenge with one of its passkeys. */
export async function signWithPasskey(options: object): Promise<Body<'/api/auth/passkey'>> {
  const { startAuthentication } = await library();
  type Options = Parameters<typeof startAuthentication>[0]['optionsJSON'];
  const signed = await startAuthentication({ optionsJSON: options as Options });
  return signed as unknown as Body<'/api/auth/passkey'>;
}
