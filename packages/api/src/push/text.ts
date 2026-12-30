import type { FarmNotification } from '@plastic-barrel/core';
import { closedSuffix, type Language, notificationLine } from '@plastic-barrel/notification-texts';

/** A notification for the service worker to show (`sw.js`). */
export interface ShowMessage {
  type: 'show';
  /** Names it on the device: a later message with the same tag takes its place. */
  tag: string;
  title: string;
  body: string;
  /** The page of the app a tap opens. */
  path: string;
  silent: boolean;
  /** Sounds again although a notification with this tag is on the screen. */
  renotify: boolean;
  lang: Language;
}

/** Takes notifications off the screen; the title and the body show when nothing else would. */
export interface CloseMessage {
  type: 'close';
  tags: string[];
  title: string;
  body: string;
  lang: Language;
}

export const APP_NAME = 'Plastic Barrel';

const TEXTS = {
  en: {
    timeToGo: 'Time to go',
    on: 'Notifications are on for this device.',
    read: '✓ Notifications read',
  },
  uk: {
    timeToGo: 'Час іти',
    on: 'Сповіщення на цьому пристрої ввімкнено.',
    read: '✓ Сповіщення прочитано',
  },
} satisfies Record<Language, Record<string, string>>;

/** Kinds whose detail names printers, a tool, a temperature or times; any other may be Klipper's own words. */
function safeDetail(notification: FarmNotification): string | null {
  const { kind, reason, detail } = notification;
  const plain =
    kind === 'printers_unreachable' ||
    kind === 'printers_reachable' ||
    kind === 'spool_replaced_question' ||
    kind === 'spool_change_now' ||
    (kind === 'printer_warning' && reason === 'paused_hot_nozzle');
  return plain ? (detail ?? null) : null;
}

/** Kinds whose reason a person typed, or names a person's choice that reads wrong without them. */
function safeReason({ kind, reason }: FarmNotification): string | null {
  return kind.startsWith('print_block_') || kind === 'scheduler_mode_changed' ? null : reason;
}

/**
 * What a push says of a notification (Web Push spec 4): the line chats get, without names of people,
 * notes, file names and Klipper's words. The printer is the title, with the tool a question is about.
 * Without the person's `timeZone` it says no times.
 */
export function wordsOf(
  language: Language,
  notification: FarmNotification,
  timeZone: string | null = null,
): { title: string; body: string } {
  const { kind, printerName, bed } = notification;
  const line = notificationLine(
    language,
    kind,
    printerName,
    safeReason(notification),
    bed,
    null,
    null,
    safeDetail(notification),
    timeZone,
  );
  const tool = kind === 'spool_replaced_question' ? (notification.detail ?? '') : '';
  const title = tool === '' ? printerName : `${printerName} ${tool}`;
  const start = `${title}: `;
  if (printerName === '' || !line.startsWith(start)) return { title: APP_NAME, body: line };
  return { title, body: capital(language, line.slice(start.length)) };
}

function capital(language: Language, text: string): string {
  return text.slice(0, 1).toLocaleUpperCase(language) + text.slice(1);
}

/** The page a tap opens (spec 7); `canSeePrinters` is false for a person without `printers.view`. */
export function pathOf(notification: FarmNotification, canSeePrinters: boolean): string {
  const uploadId = notification.upload?.uploadId ?? null;
  if (notification.kind === 'one_off_waiting' && uploadId !== null) {
    return `/plates?printOnce=${uploadId}`;
  }
  return notification.printerId !== null && canSeePrinters
    ? `/printers/${notification.printerId}`
    : '/notifications';
}

/** The closing of a notification: its line again, with "✓" and why. */
export function closing(language: Language, notification: FarmNotification): CloseMessage {
  const { title, body } = wordsOf(language, notification);
  const mark = closedSuffix(language, notification.closedReason ?? '');
  return {
    type: 'close',
    tags: [notification.id],
    title,
    body: `${body} ${mark}`,
    lang: language,
  };
}

/** The person read these in the app on another device. */
export function readElsewhere(language: Language, tags: string[]): CloseMessage {
  return { type: 'close', tags, title: APP_NAME, body: TEXTS[language].read, lang: language };
}

/** The first message to a device, which shows that the whole way works. */
export function turnedOn(language: Language): ShowMessage {
  return {
    type: 'show',
    tag: 'turned-on',
    title: APP_NAME,
    body: TEXTS[language].on,
    path: '/notification-settings',
    silent: false,
    renotify: true,
    lang: language,
  };
}

/** A visit's call; `location` is given on a farm with several, `silent` to a person who knows. */
export function timeToGo(
  language: Language,
  visit: { tag: string; printers: string[]; location: string | null; silent: boolean },
): ShowMessage {
  const printers = visit.printers.join(', ');
  return {
    type: 'show',
    tag: visit.tag,
    title: TEXTS[language].timeToGo,
    body: visit.location === null ? printers : `${visit.location}: ${printers}`,
    path: '/',
    silent: visit.silent,
    renotify: !visit.silent,
    lang: language,
  };
}

/** The call is over: someone is on the way, the visit is done or the person declined it. */
export function callOver(language: Language, tag: string): CloseMessage {
  return {
    type: 'close',
    tags: [tag],
    title: APP_NAME,
    body: `✓ ${TEXTS[language].timeToGo}`,
    lang: language,
  };
}
