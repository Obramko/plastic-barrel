import { commandTexts, type Language } from '@plastic-barrel/core';
import type { Principal } from '../auth/plugin.ts';
import type { TestApp } from '../test-app.ts';
import { FarmBook } from './book.ts';
import type { CommandContext, Resolution, Step } from './model.ts';

/** Socks at work in a chat, with exactly these permissions. */
export function chatPerson(userId: string, permissions: string[]): Principal {
  return {
    userId,
    username: 'socks',
    roles: [],
    permissions: new Set(permissions),
    via: 'session',
    actsVia: 'bot',
    tokenName: null,
    tokenId: null,
    sessionHash: null,
    kiosk: null,
  };
}

/** What a handler works with, reading and acting through the test farm's own routes. */
export function commandContext(
  farm: { t: TestApp },
  person: Principal,
  said: { own?: string; forwarded?: string } = {},
  language: Language = 'en',
): CommandContext {
  const { accounts, app, clock } = farm.t;
  return {
    person,
    book: new FarmBook((url) => app.readAs(person, url)),
    act: (request) => app.actAs(person, request),
    holders: async (permission) =>
      (await accounts.listUsers())
        .filter(({ permissions }) => permissions.includes(permission))
        .map(({ username }) => username),
    texts: commandTexts(language),
    now: clock.now(),
    timeZone: 'UTC',
    language,
    own: said.own ?? '',
    forwarded: said.forwarded ?? null,
  };
}

/** The labels of a question or a card, row by row. */
export function labels(resolution: Resolution): string[][] {
  if (resolution.kind === 'refuse') return [];
  return resolution.rows.map((row) => row.map(({ label }) => label));
}

/** What the button with this label does. */
export function stepOf(resolution: Resolution, label: string): Step {
  const found =
    resolution.kind === 'refuse'
      ? undefined
      : resolution.rows.flat().find((button) => button.label === label);
  if (found === undefined) throw new Error(`No button ${label} in ${JSON.stringify(resolution)}`);
  return found.do;
}

/** The input after pressing a choice of a question. */
export function chosen<I>(input: I, resolution: Resolution, label: string): I {
  const step = stepOf(resolution, label);
  if (step.do !== 'set') throw new Error(`${label} chooses nothing`);
  return { ...input, ...step.patch };
}
