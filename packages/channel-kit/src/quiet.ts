import { quietSound } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import type { ButtonRow } from './controls.ts';
import type { ChannelLink } from './links.ts';
import { endTime, type Language, quietText } from './messages.ts';

/** The quiet hours of a chat's user as `GET /api/channel-links/{channel}/{address}/quiet-until` says. */
export type QuietState =
  paths['/api/channel-links/{channel}/{address}/quiet-until']['get']['responses'][200]['content']['application/json'];

/**
 * How a notification goes out to the chat at `now` by its quiet hours (release spec 5.5): `day` as
 * by day, `ring` through them, `silent`, or `report` for one that waits for the morning report.
 */
export function quietSoundOf(
  link: ChannelLink,
  event: { kind: string; reason?: string | null; shelf?: string | null },
  now: Date,
): 'day' | 'ring' | 'silent' | 'report' {
  return quietSound(
    {
      inStretch: link.quiet.stretches.some((stretch) => stretch.from <= now && now < stretch.to),
      modes: link.quiet.modes,
      dangerRings: link.quiet.dangerRings,
    },
    { kind: event.kind, reason: event.reason ?? null, shelf: event.shelf ?? null },
  );
}

/** Whether the chat is a private chat whose user is in a quiet stretch at `now` (spec 4.8.3a). */
export function inQuietStretch(link: ChannelLink | null, now: Date): boolean {
  if (link === null || link.chatKind !== 'private') return false;
  return link.quiet.stretches.some((stretch) => stretch.from <= now && now < stretch.to);
}

/**
 * The data of the "do not disturb" buttons: one hour, three hours, until morning, and the sound
 * back on.
 */
export const QUIET_DATA = /^q:(60|180|m|off)$/;

/** What the state says, in the chat's language and time zone. */
export function quietStateText(language: Language, state: QuietState, now: Date): string {
  const texts = quietText(language);
  const time = (at: string) => endTime(language, state.timeZone, at, now.toISOString());
  if (state.quietUntil !== null) {
    const head = texts.quietUntil(time(state.quietUntil));
    return state.dangerRings ? `${head} ${texts.dangerRings}` : head;
  }
  return state.next === null
    ? texts.notQuiet
    : `${texts.notQuiet} ${texts.next(time(state.next.from), time(state.next.to))}`;
}

/** The "do not disturb" buttons under the state, with "Turn the sound back on" while one is set. */
export function quietRows(language: Language, state: QuietState): ButtonRow[] {
  const texts = quietText(language);
  const rows: ButtonRow[] = [
    [
      { text: texts.hourButton, data: 'q:60' },
      { text: texts.threeHoursButton, data: 'q:180' },
      { text: texts.morningButton, data: 'q:m' },
    ],
  ];
  if (state.until !== null) rows.push([{ text: texts.soundButton, data: 'q:off' }]);
  return rows;
}

/** The body of `PUT …/quiet-until` for a press of a "do not disturb" button (`QUIET_DATA`'s group). */
export function quietChoiceBody(
  choice: string,
  now: Date,
): { morning: true } | { until: string | null } {
  if (choice === 'm') return { morning: true };
  return {
    until:
      choice === 'off' ? null : new Date(now.getTime() + Number(choice) * 60_000).toISOString(),
  };
}
