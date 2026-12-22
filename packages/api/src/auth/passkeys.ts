import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { Clock } from '@plastic-barrel/core';
import type { NewPasskey, PasskeyRecord } from '@plastic-barrel/db';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';

/** Why passkeys cannot work at the farm's public address (accounts spec 5.1). */
export type NoPasskeys = 'no_address' | 'not_https' | 'ip_address';

/** Where passkeys work: the host name they belong to and the one origin the browser may be at. */
export interface PasskeyHost {
  host: string;
  origin: string;
}

/**
 * Where passkeys can work on this farm, or why they cannot. It goes by the farm's public address and
 * never by the request, whose host a client can forge. Browsers tie a passkey to a host name, not to
 * an IP address, and allow them over HTTPS only, except on `localhost`.
 */
export function passkeyHost(publicUrl: string): PasskeyHost | NoPasskeys {
  if (publicUrl === '') return 'no_address';
  const { protocol, hostname, origin } = new URL(publicUrl);
  // The URL keeps the brackets of an IPv6 address.
  if (isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) return 'ip_address';
  if (protocol !== 'https:' && hostname !== 'localhost') return 'not_https';
  return { host: hostname, origin };
}

/** How long a person has at their device before the challenge is forgotten. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Challenges kept at most; the oldest go first, so a flood of starts cannot fill the memory. */
const MAX_PENDING = 10_000;

interface Pending {
  challenge: string;
  /** Who adds a passkey; null while someone signs in, as nobody knows yet who it is. */
  userId: string | null;
  at: PasskeyHost;
  expiresAt: number;
}

/** A passkey that was checked and is ready to be stored, but for its owner and name. */
export type CheckedPasskey = Omit<NewPasskey, 'userId' | 'name'>;

export type SignInCheck =
  | { ok: true; passkey: PasskeyRecord; counter: number }
  | { ok: false; reason: string };

// The library takes most of a second to load, and most starts of the server never need it.
const library = () => import('@simplewebauthn/server');

/**
 * The two halves of WebAuthn on the server: options with a fresh challenge, then the check of what
 * the device signed. A challenge stays in this process under a random id that the browser carries in
 * a cookie, works once and runs out after five minutes, as in sign-in with Google; the core runs as
 * a single instance (ADR 0007). Every ceremony asks the device to check the person.
 */
export class Passkeys {
  readonly #clock: Clock;
  readonly #pending = new Map<string, Pending>();

  constructor(options: { clock: Clock }) {
    this.#clock = options.clock;
  }

  /** What the browser needs to make a passkey for this person, and the id for the cookie. */
  async startAdding(
    at: PasskeyHost,
    user: { id: string; username: string },
    existing: readonly PasskeyRecord[],
  ) {
    const { generateRegistrationOptions } = await library();
    const options = await generateRegistrationOptions({
      rpName: 'plastic-barrel',
      rpID: at.host,
      userName: user.username,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map(({ credentialId, transports }) => ({
        id: credentialId,
        transports,
      })),
      // The passkey stands in for the name and the password, so the device must know both the
      // account and the person.
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: CHALLENGE_TTL_MS,
    });
    return { id: this.#remember(options.challenge, user.id, at), options };
  }

  /** Checks the passkey a device made; null when it does not answer this person's challenge. */
  async finishAdding(
    id: string | undefined,
    userId: string,
    response: RegistrationResponseJSON,
  ): Promise<CheckedPasskey | null> {
    const pending = this.#take(id);
    if (pending === null || pending.userId !== userId) return null;
    const { verifyRegistrationResponse } = await library();
    try {
      const result = await verifyRegistrationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.at.origin,
        expectedRPID: pending.at.host,
        requireUserVerification: true,
      });
      if (!result.verified) return null;
      const { credential } = result.registrationInfo;
      return {
        credentialId: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports ?? [],
        host: pending.at.host,
      };
    } catch {
      return null;
    }
  }

  /** What the browser needs to sign someone in with any passkey it has for the farm. */
  async startSignIn(at: PasskeyHost) {
    const { generateAuthenticationOptions } = await library();
    const options = await generateAuthenticationOptions({
      rpID: at.host,
      userVerification: 'required',
      timeout: CHALLENGE_TTL_MS,
    });
    return { id: this.#remember(options.challenge, null, at), options };
  }

  /** Checks what a device signed with a passkey that `find` knows. */
  async finishSignIn(
    id: string | undefined,
    response: AuthenticationResponseJSON,
    find: (credentialId: string) => Promise<PasskeyRecord | null>,
  ): Promise<SignInCheck> {
    const pending = this.#take(id);
    if (pending === null || pending.userId !== null) return { ok: false, reason: 'no_challenge' };
    const passkey = await find(response.id);
    if (passkey === null) return { ok: false, reason: 'unknown_passkey' };
    // The device names the account it signs for; it must be the one the farm keeps the passkey for.
    if (response.response.userHandle !== Buffer.from(passkey.userId).toString('base64url')) {
      return { ok: false, reason: 'another_user' };
    }
    const { verifyAuthenticationResponse } = await library();
    try {
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.at.origin,
        expectedRPID: pending.at.host,
        credential: {
          id: passkey.credentialId,
          publicKey: Uint8Array.from(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
      return result.verified
        ? { ok: true, passkey, counter: result.authenticationInfo.newCounter }
        : { ok: false, reason: 'wrong_signature' };
    } catch (error) {
      // The message names what did not match, such as the origin or the counter; none of it is secret.
      return { ok: false, reason: error instanceof Error ? error.message : 'unknown' };
    }
  }

  #remember(challenge: string, userId: string | null, at: PasskeyHost): string {
    const now = this.#clock.now().getTime();
    for (const [id, pending] of this.#pending) {
      if (pending.expiresAt > now && this.#pending.size < MAX_PENDING) break;
      this.#pending.delete(id);
    }
    const id = randomBytes(32).toString('base64url');
    this.#pending.set(id, { challenge, userId, at, expiresAt: now + CHALLENGE_TTL_MS });
    return id;
  }

  /** The challenge behind the cookie, which is then gone whatever comes of it. */
  #take(id: string | undefined): Pending | null {
    const pending = id === undefined ? undefined : this.#pending.get(id);
    if (id === undefined || pending === undefined) return null;
    this.#pending.delete(id);
    return pending.expiresAt > this.#clock.now().getTime() ? pending : null;
  }
}
