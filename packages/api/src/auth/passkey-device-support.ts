import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

/** Test support: a device that makes passkeys and signs with them, as a phone or a laptop would. */
export interface DeviceOptions {
  /** The address the browser is at. */
  origin: string;
  /** Whether the device checks the person by fingerprint, face or PIN. */
  verifiesPerson?: boolean;
  /** Counts its uses, as a security key does; synced passkeys always say 0. */
  counts?: boolean;
}

interface Made {
  id: Buffer;
  key: KeyObject;
  host: string;
  userHandle: string;
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64 = (data: Buffer) => data.toString('base64url');

/** The little CBOR a passkey needs: whole numbers, bytes, texts and maps. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  const head = (major: number, size: number) =>
    size < 24
      ? Buffer.from([(major << 5) | size])
      : size < 256
        ? Buffer.from([(major << 5) | 24, size])
        : Buffer.from([(major << 5) | 25, size >> 8, size & 255]);
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  const entries = [...value].flatMap(([key, item]) => [cbor(key), cbor(item as Buffer)]);
  return Buffer.concat([head(5, value.size), ...entries]);
}

export class FakeDevice {
  readonly options: DeviceOptions;
  uses = 0;
  made: Made | null = null;

  constructor(options: DeviceOptions) {
    this.options = options;
  }

  #clientData(type: string, challenge: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin: this.options.origin, crossOrigin: false }),
    );
  }

  /** Flags: the person is present (1), was verified (4), and a new key follows (64). */
  #authenticatorData(host: string, made: Buffer | null): Buffer {
    const verified = this.options.verifiesPerson === false ? 0 : 4;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.options.counts === true ? this.uses : 0);
    const flags = Buffer.from([1 | verified | (made === null ? 0 : 64)]);
    return Buffer.concat([sha256(host), flags, counter, made ?? Buffer.alloc(0)]);
  }

  /** Answers `navigator.credentials.create()` with these options. */
  // biome-ignore lint/suspicious/noExplicitAny: the options as the server's JSON
  create(options: any) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const id = randomBytes(16);
    this.made = { id, key: privateKey, host: options.rp.id, userHandle: options.user.id };
    this.uses = 1;
    const coseKey = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x as string, 'base64url')],
        [-3, Buffer.from(jwk.y as string, 'base64url')],
      ]),
    );
    const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, coseKey]);
    const attestation = cbor(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', this.#authenticatorData(options.rp.id, attested)],
      ]),
    );
    return {
      id: b64(id),
      rawId: b64(id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.#clientData('webauthn.create', options.challenge)),
        attestationObject: b64(attestation),
        transports: ['internal'],
      },
    };
  }

  /** Answers `navigator.credentials.get()` with these options. */
  // biome-ignore lint/suspicious/noExplicitAny: the options as the server's JSON
  get(options: any) {
    if (this.made === null) throw new Error('This device has no passkey');
    const { id, key, userHandle } = this.made;
    this.uses += 1;
    const authData = this.#authenticatorData(options.rpId, null);
    const clientData = this.#clientData('webauthn.get', options.challenge);
    return {
      id: b64(id),
      rawId: b64(id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(sign('sha256', Buffer.concat([authData, sha256(clientData)]), key)),
        userHandle,
      },
    };
  }
}
