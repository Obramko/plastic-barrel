import { randomInt } from 'node:crypto';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings, type Language } from '@plastic-barrel/core';
import type { AccountRepository, KioskRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { kioskPermissions, SESSION_COOKIE, sessionCookieOptions } from '../auth/plugin.ts';
import { SignInThrottle } from '../auth/sign-in-throttle.ts';
import { hashToken, newToken } from '../auth/tokens.ts';
import { fail, TooManyAttempts } from '../errors.ts';
import { DateTime, ErrorBody, IdParams, Me } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a pairing or a typed code works (kiosk design, section 3). */
const PAIRING_MS = 10 * MINUTE;
/** The QR code's letters: no 0, 1, I or O, which a person could read as one another. */
const QR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const QR_LENGTH = 10;

/** A screen named by the first free number, in the farm's language. */
const SCREEN_NAMES: Record<Language, (n: number) => string> = {
  en: (n) => `Screen ${n}`,
  uk: (n) => `Екран ${n}`,
};

const QrCode = Type.String({ pattern: `^[${QR_ALPHABET}]{${QR_LENGTH}}$` });
const Pairing = Type.Object({
  code: Type.String({ description: 'The public code the QR address carries.' }),
  secret: Type.String({
    description: 'Kept by this screen alone; a claim with it gets the session.',
  }),
  expiresAt: DateTime,
});
const TypedCode = Type.Object({
  code: Type.String({ description: 'Eight digits, typed on the kiosk.' }),
  expiresAt: DateTime,
});

function qrCode(): string {
  let code = '';
  for (let i = 0; i < QR_LENGTH; i++) code += QR_ALPHABET[randomInt(QR_ALPHABET.length)];
  return code;
}

function digits(): string {
  return String(randomInt(100_000_000)).padStart(8, '0');
}

/**
 * Signing a screen in as a kiosk without a keyboard (kiosk design, section 3): a QR code that a
 * phone with `kiosks.manage` approves, as in an OAuth device grant (RFC 8628), or eight digits from the
 * Kiosks tab typed on the screen.
 */
export function kioskPairingRoutes(
  app: FastifyInstance,
  deps: {
    kiosks: KioskRepository;
    accounts: AccountRepository;
    settings: SettingsService;
    clock: Clock;
    cookieSecure: boolean;
    clientAddress: (request: FastifyRequest) => string;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['kiosks'];
  const now = () => deps.clock.now();
  // Five wrong codes from one address in a minute lock it for a minute.
  const wrongCodes = new SignInThrottle({
    clock: deps.clock,
    limits: { accountFailures: 5, addressFailures: 5, windowMs: MINUTE, lockMs: MINUTE },
  });
  // A public route that writes a row: thirty pairings a minute from one address at most.
  const newPairings = new SignInThrottle({
    clock: deps.clock,
    limits: { accountFailures: 30, addressFailures: 30, windowMs: MINUTE, lockMs: MINUTE },
  });

  function tooMany(reply: FastifyReply, retryAfterSec: number) {
    return reply
      .code(429)
      .header('retry-after', String(retryAfterSec))
      .send({ ...fail('too_many_attempts', 'Too many attempts; try again later'), retryAfterSec });
  }

  /** Starts the screen's session as the kiosk, sets its cookie and answers who it is now. */
  async function signIn(
    reply: FastifyReply,
    pairing: { kioskId: string; screenName: string | null; approvedBy: string },
  ) {
    const kiosk = await deps.kiosks.findByUser(pairing.kioskId);
    const user = await deps.accounts.getUser(pairing.kioskId);
    if (kiosk === null || user === null) {
      return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
    }
    const farm = await deps.settings.farm();
    const days = effectiveSettings(farm, await deps.settings.mine(kiosk.id)).kioskSessionDays;
    const at = now();
    const expiresAt = new Date(at.getTime() + days * DAY);
    const session = newToken();
    const screen = await deps.kiosks.createScreenSession(
      {
        kioskId: kiosk.id,
        tokenHash: session.hash,
        name: pairing.screenName,
        connectedBy: pairing.approvedBy,
      },
      SCREEN_NAMES[effectiveSettings(farm, {}).language],
      at,
      expiresAt,
    );
    reply.setCookie(
      SESSION_COOKIE,
      session.value,
      sessionCookieOptions(deps.cookieSecure, expiresAt),
    );
    return reply.code(200).send({
      id: user.id,
      username: user.username,
      roles: user.roles,
      permissions: kioskPermissions(kiosk.kind, user.permissions),
      kiosk: { id: kiosk.id, name: kiosk.name, kind: kiosk.kind, screenName: screen.name },
    });
  }

  api.post(
    '/api/kiosk/pairings',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Starts connecting this screen: a 10-character code for the QR address (`/pair?code=…`) and a secret the screen keeps. Works for 10 minutes. No sign-in needed; 429 `too_many_attempts` after 30 in a minute from one address.',
        response: { 201: Pairing, 429: TooManyAttempts },
      },
    },
    async (request, reply) => {
      const address = deps.clientAddress(request);
      const verdict = newPairings.fail('kiosk-pairing', address);
      if (verdict.locked) return tooMany(reply, verdict.retryAfterSec);
      const secret = newToken();
      const expiresAt = new Date(now().getTime() + PAIRING_MS);
      for (;;) {
        const code = qrCode();
        const created = await deps.kiosks.createPairing(
          {
            kind: 'qr',
            codeHash: hashToken(code),
            secretHash: secret.hash,
            kioskId: null,
            screenName: null,
            approvedBy: null,
            expiresAt,
          },
          now(),
        );
        if (created) return reply.code(201).send({ code, secret: secret.value, expiresAt });
      }
    },
  );

  api.get(
    '/api/kiosk/pairings/:code',
    {
      config: { permission: 'kiosks.manage' },
      schema: {
        tags,
        description:
          'Whether a QR code still works, for the phone that scanned it. 404 `pairing_not_found` when unknown or expired.',
        params: Type.Object({ code: QrCode }),
        response: { 200: Type.Object({ expiresAt: DateTime }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const pairing = await deps.kiosks.findQrPairing(hashToken(request.params.code), now());
      return (
        pairing ??
        reply.code(404).send(fail('pairing_not_found', 'This code is unknown or expired'))
      );
    },
  );

  api.post(
    '/api/kiosk/pairings/:code/approve',
    {
      config: { permission: 'kiosks.manage' },
      schema: {
        tags,
        description:
          'Lets the screen that showed this QR code sign in as the kiosk, under `screenName` (or "Screen N"). The screen gets its session at its next claim. 404 `pairing_not_found`, `kiosk_not_found`.',
        params: Type.Object({ code: QrCode }),
        body: Type.Object({
          kioskId: Type.String({ format: 'uuid' }),
          screenName: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
        }),
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.kiosks.findByUser(request.body.kioskId)) === null) {
        return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
      }
      const approved = await deps.kiosks.approvePairing(
        hashToken(request.params.code),
        {
          kioskId: request.body.kioskId,
          screenName: request.body.screenName?.trim() || null,
          approvedBy: request.principal?.username ?? '',
        },
        now(),
      );
      if (!approved) {
        return reply.code(404).send(fail('pairing_not_found', 'This code is unknown or expired'));
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/kiosk/pairings/claim',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Asked by the screen every 2 seconds with its secret. 202 `waiting` until the pairing is approved, then 200 with the kiosk session cookie, once. 404 `pairing_not_found` for an unknown or expired secret: a photo of the QR code gives nobody a session.',
        body: Type.Object({ secret: Type.String({ maxLength: 200 }) }),
        response: {
          200: Me,
          202: Type.Object({ status: Type.Literal('waiting') }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const claim = await deps.kiosks.claimPairing(hashToken(request.body.secret), now());
      if (claim === null) {
        return reply
          .code(404)
          .send(fail('pairing_not_found', 'This pairing is unknown or expired'));
      }
      if (claim.status === 'waiting') return reply.code(202).send({ status: 'waiting' });
      return signIn(reply, claim);
    },
  );

  api.post(
    '/api/kiosks/:id/codes',
    {
      config: { permission: 'kiosks.manage' },
      schema: {
        tags,
        description:
          'Eight digits to type on a screen so it signs in as this kiosk, once, within 10 minutes. Earlier codes stay good until they expire. 404 `kiosk_not_found`.',
        params: IdParams,
        response: { 201: TypedCode, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.kiosks.findByUser(request.params.id)) === null) {
        return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
      }
      const expiresAt = new Date(now().getTime() + PAIRING_MS);
      for (;;) {
        const code = digits();
        const created = await deps.kiosks.createPairing(
          {
            kind: 'code',
            codeHash: hashToken(code),
            secretHash: null,
            kioskId: request.params.id,
            screenName: null,
            approvedBy: request.principal?.username ?? '',
            expiresAt,
          },
          now(),
        );
        if (created) return reply.code(201).send({ code, expiresAt });
      }
    },
  );

  api.post(
    '/api/kiosk/redeem',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Signs this screen in with a typed code: 200 with the kiosk session cookie. 400 `wrong_code` for a wrong, used or expired code; after five wrong codes in a minute from one address, 429 `too_many_attempts` for the rest of a minute.',
        body: Type.Object({ code: Type.String({ maxLength: 20 }) }),
        response: { 200: Me, 400: ErrorBody, 404: ErrorBody, 429: TooManyAttempts },
      },
    },
    async (request, reply) => {
      const address = deps.clientAddress(request);
      const locked = wrongCodes.check('kiosk-code', address);
      if (locked.locked) return tooMany(reply, locked.retryAfterSec);
      const code = request.body.code.replace(/\s/g, '');
      const taken = /^\d{8}$/.test(code)
        ? await deps.kiosks.takeCode(hashToken(code), now())
        : null;
      if (taken === null) {
        const verdict = wrongCodes.fail('kiosk-code', address);
        if (verdict.locked) return tooMany(reply, verdict.retryAfterSec);
        return reply.code(400).send(fail('wrong_code', 'Wrong code'));
      }
      return signIn(reply, { ...taken, screenName: null });
    },
  );
}
