/**
 * Google Chat extension entry point: `node packages/ext-google-chat/src/main.ts`. Configuration comes
 * from the environment (see config.ts and CONTRIBUTING.md).
 */
import {
  Apologies,
  beatOnFarmAnswers,
  ChannelRecord,
  DispatcherMessages,
  detailsRunOf,
  EventsClient,
  Farewells,
  farmStartsNextOf,
  Heartbeat,
  healthFile,
  inQuietStretch,
  isDanger,
  LinkCache,
  latestNotificationsOf,
  Notifier,
  QuietReports,
  reportBot,
  ShiftEndQuestionMessages,
  Sweep,
  VisitMessages,
  waitingRunsOf,
} from '@plastic-barrel/channel-kit';
import { systemClock } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { CHANNEL, GoogleChatBot } from './bot.ts';
import { messageOf } from './cards.ts';
import { AccessTokens, ChatApi, credentialsOf } from './chat-api.ts';
import { EventAddress, type GoogleChatConfig, loadConfig } from './config.ts';
import { DayReplies } from './day-replies.ts';
import { DayThreads, isHead } from './day-thread.ts';
import { DirectMessages } from './direct.ts';
import { LastEventReporter } from './last-event.ts';
import {
  ChatOutbox,
  cannotEdit,
  HeldInQuietHours,
  LeftOut,
  notifierOutbox,
  rowsOutbox,
  visitOutbox,
} from './outbox.ts';
import { QuietDigest } from './quiet.ts';
import { startEventServer } from './server.ts';
import { presenceButtons, SpacePresence } from './space-presence.ts';
import { EventVerifier } from './verify.ts';

/** The farm's public address is re-read at least this often, so a change applies without a restart. */
const SETTINGS_TTL_MS = 60_000;
/** Linked chats, their permissions and languages are re-read at least this often. */
const LINKS_TTL_MS = 60_000;
/**
 * What the bot report names the bot by. A Chat app has no username of its own that the extension
 * could read, so it is the same for every farm.
 */
const BOT_USERNAME = 'google-chat-app';
/**
 * How often the core is asked which visit reminders, next-visit messages and questions are due;
 * one is at most this late.
 */
const POLL_MS = 30_000;

let config: GoogleChatConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(`[google-chat] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

/** The error's message and the messages of the errors it wraps. */
function describe(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    parts.push(current instanceof Error ? current.message : String(current));
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join(': ');
}

/** The only way this process writes to its output; the API token never reaches it. */
function log(message: string, error?: unknown): void {
  const detail = error === undefined ? '' : `: ${describe(error)}`;
  console.error(`[google-chat] ${message}${detail}`.replaceAll(config.apiToken, '<api-token>'));
}

process.on('unhandledRejection', (error) => {
  log('unexpected failure', error);
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  log('unexpected failure', error);
  process.exit(1);
});

const client = createPlasticBarrelClient(config.apiUrl, { token: config.apiToken });
// The container's healthcheck reads this: the farm keeps answering the bot.
beatOnFarmAnswers(
  client,
  new Heartbeat({
    file: healthFile('google-chat'),
    signals: ['farm'],
    clock: systemClock,
    onError: (error) => log('could not write the heartbeat', error),
  }),
);
const address = new EventAddress(client, SETTINGS_TTL_MS);
const links = new LinkCache(client, LINKS_TTL_MS, CHANNEL);
const chat = new ChatApi({
  root: config.chatApiRoot,
  // A fake Chat API takes any token; the real one gets tokens the core mints from the key.
  tokens:
    config.fakeToken === null
      ? new AccessTokens(credentialsOf(client), systemClock)
      : { get: async () => config.fakeToken ?? '', invalidate: () => {} },
});
// What the bot sends and what people press go to the record (notifications plan R2).
const record = new ChannelRecord({
  client,
  channel: CHANNEL,
  onError: (error) => log('could not write to the record of sent messages', error),
});
// A space with a day thread shows when to go in its head message instead (Google spec 8.2).
const dayThreads = new DayThreads({
  client,
  links,
  chat,
  record,
  clock: systemClock,
  pollMs: POLL_MS,
  extra: (space, several) => ({ who_will_be_there: presenceButtons(space.language, several) }),
  onError: (error) => log('could not keep a day thread', error),
});
// Chat cannot send a direct message without a sound: in quiet hours ordinary messages are held.
// New messages to a space with an open day thread reply in it.
const outbox = new ChatOutbox({
  chat,
  holds: async (address) =>
    inQuietStretch(await links.get(address).catch(() => null), systemClock.now()),
  threadOf: (address) => dayThreads.threadOf(address),
});
// What a space's day thread hears, by its settings (Google spec 8.4).
const replies = new DayReplies({
  client,
  links,
  outbox,
  threads: dayThreads,
  clock: systemClock,
  record,
  onError: (error) => log('could not reply in a day thread', error),
});
/**
 * Logs a failure, but not a message held through quiet hours or left out of a day thread: neither
 * is a failure.
 */
const failed = (what: string) => (error: unknown) => {
  if (!(error instanceof HeldInQuietHours) && !(error instanceof LeftOut)) log(what, error);
};
// Links in notifications go to the farm's public address as it is when the bot starts.
const webUrl = await address.publicUrl().catch(() => null);
// Who is owed an apology after their farewell (notifications design 5.8).
const apologies = new Apologies(systemClock);
const notifier = new Notifier<string>({
  apologies,
  links,
  ...notifierOutbox(outbox, chat),
  waitingRuns: waitingRunsOf(client),
  farmStartsNext: farmStartsNextOf(client),
  detailsRun: detailsRunOf(client),
  ...(webUrl === null ? {} : { webUrl }),
  record,
  skips: (link, event) => replies.skipsNotification(link, event),
  onError: failed('could not send a notification'),
});
// One message per chat and visit (notifications design 5); a day thread gets the call as a reply.
const visits = new VisitMessages<string>({
  apologies,
  client,
  farmStartsNext: farmStartsNextOf(client),
  channel: CHANNEL,
  links,
  ...((base) => ({ ...base, ...replies.visits(base) }))(visitOutbox(outbox, chat)),
  pollMs: POLL_MS,
  record,
  onError: failed('could not keep a visit message'),
});
// The goodbye when the farm needs nothing more from a person that day (notifications design 5.8).
const farewells = new Farewells<string>({
  apologies,
  client,
  channel: CHANNEL,
  links,
  ...visitOutbox(outbox, chat),
  pollMs: POLL_MS,
  record,
  clock: systemClock,
  onError: failed('could not say goodbye'),
});
// Free printers for the people who start prints (notifications design 8). A Google Chat direct
// message cannot be silent, so it rings like the other dispatcher messages.
const dispatcherMessages = new DispatcherMessages<string>({
  client,
  channel: CHANNEL,
  ...visitOutbox(outbox, chat),
  pollMs: POLL_MS,
  record,
  onError: failed('could not tell the dispatchers of free printers'),
});
// A space that removes messages already sent loses the ones with nothing to close a day later.
const sweep = new Sweep<string>({
  record,
  links,
  notifications: latestNotificationsOf(client),
  remove: (_address, name) => chat.delete(name),
  refOf: (recorded) => recorded,
  gone: cannotEdit,
  isHead,
  clock: systemClock,
  onError: failed('could not remove an old message'),
});
const shiftEndQuestions = new ShiftEndQuestionMessages<string>({
  client,
  channel: CHANNEL,
  links,
  ...rowsOutbox(outbox),
  pollMs: POLL_MS,
  record,
  onError: failed('could not ask until when'),
});
// When a person's quiet stretch ends, one message lists what is still open for them.
const quietDigest = new QuietDigest({
  client,
  links,
  digest: (to, held) => notifier.digest(to, held),
  clock: systemClock,
  onError: failed('could not send what waited through quiet hours'),
});
// The evening and morning reports of quiet hours; a space with an open day thread gets them there.
// Chat cannot send without a sound, so they go out at once rather than wait out the quiet.
const quietReports = new QuietReports({
  client,
  links,
  channel: CHANNEL,
  send: (link, text) => outbox.send(link.address, messageOf(text), true),
  clock: systemClock,
  onError: failed('could not send a report of quiet hours'),
});
// The presence buttons of a day thread act for whoever pressed them; the head follows.
const spacePresence = new SpacePresence({
  client,
  clock: systemClock,
  onNoted: async (noted) => {
    void dayThreads.refresh();
    await replies.noted(noted);
  },
});
const direct = new DirectMessages({
  client,
  outbox,
  spacePresence,
  clock: systemClock,
  publicUrl: () => address.publicUrl(),
  // The notifier and the visit messages sent the clear buttons, so they take them off.
  buttons: {
    show: async (address, ref, id, rows) =>
      (await notifier.show(address, ref, id, rows)) || visits.show(address, ref, id, rows),
    finish: async (address, ref, id, done) =>
      (await notifier.finish(address, ref, id, done)) || visits.finish(address, ref, id, done),
  },
  record,
  onOnMyWayChange: async () => {
    await Promise.all([visits.refresh(), dayThreads.refresh()]);
  },
  onSpaceOnMyWay: (space, sender, going) => replies.onMyWay(space, sender, going),
  onShiftEndAnswer: () => shiftEndQuestions.refresh(),
  onError: (error) => log('a press failed', error),
});
const events = new EventsClient({
  baseUrl: config.apiUrl,
  token: config.apiToken,
  client,
  onNotification: (event) => {
    notifier.push(event).catch((error: unknown) => log('could not queue a notification', error));
    void replies.notification(event);
    // A danger shows on the day thread's head at once; anything else at its next look, at most
    // 30 seconds away: the head reads the whole farm each time (load test of 30.11, finding 3).
    if (isDanger(event)) void dayThreads.refresh();
  },
  // A notification closed: drop its waiting line, and mark what was sent where chats ask for it.
  onClosed: ({ id, closedReason, closedAt }) => {
    notifier
      .close(id, closedReason, closedAt)
      .catch((error: unknown) => log('could not close a notification', error));
  },
  // A Now notification still open after 15 minutes goes once more to the people on site.
  onRepeat: (event, privateChatIds) => {
    notifier
      .repeat(event, privateChatIds)
      .catch((error: unknown) => log('could not repeat a notification', error));
  },
  onOnMyWay: () => {
    void visits.refresh();
    void dayThreads.refresh();
  },
  onVisits: () => {
    void visits.refresh();
    // The day thread's head follows the forecast at its next look: on a busy farm the forecast
    // changes many times a minute.
  },
  onError: (error) => log('event stream problem', error),
});
const bot = new GoogleChatBot({
  client,
  links,
  chat,
  address,
  clock: systemClock,
  onError: (error) => log('could not link a chat', error),
});
bot.onLinked((event, linked, command, sender) => direct.handle(event, linked, command, sender));
const lastEvent = new LastEventReporter({
  clock: systemClock,
  report: async (lastEventAt) => {
    await reportBot(client, CHANNEL, { username: BOT_USERNAME, lastEventAt });
  },
  onError: (error) => log('could not report the last event', error),
});

const server = await startEventServer({
  port: config.port,
  verifier: new EventVerifier({ certsUrl: config.certsUrl }),
  audience: () => address.eventsUrl(),
  handle: (event) => bot.handle(event),
  onVerified: () => lastEvent.seen(),
  log,
});
log(`listening for Google Chat events on port ${server.port}`);
if ((await address.eventsUrl().catch(() => null)) === null) {
  log("the farm's public address is not set: every event is refused until it is");
}

let stopping = false;
async function shutdown(reason: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`shutting down (${reason})`);
  for (const [name, stop] of [
    ['the events endpoint', () => server.stop()],
    ['link offers', () => bot.stop()],
    ['the last event report', () => lastEvent.stop()],
    ['event stream', () => events.stop()],
    ['visit messages', () => visits.stop()],
    ['farewells', () => farewells.stop()],
    ['questions until when', () => shiftEndQuestions.stop()],
    ['dispatcher messages', () => dispatcherMessages.stop()],
    ['day threads', () => dayThreads.stop()],
    ['the sweep of old messages', () => sweep.stop()],
    ['quiet hours', () => quietDigest.stop()],
    ['reports', () => quietReports.stop()],
    ['notifications', () => notifier.stop()],
    ['the record', () => record.whenIdle()],
  ] as const) {
    try {
      await stop();
    } catch (error) {
      log(`could not stop ${name} cleanly`, error);
    }
  }
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// The messages sent before a restart are edited as before: a notification that closes marks them.
try {
  const sentBefore = await record.editable();
  dayThreads.restore(sentBefore);
  const { data: recent } = await client.GET('/api/notifications', {
    params: { query: { limit: 500 } },
  });
  await notifier.restore(sentBefore, recent ?? []);
} catch (error) {
  log('could not restore the messages sent before', error);
}
await events.start();
log(`following events from ${config.apiUrl}`);
await visits.start();
await farewells.start();
await shiftEndQuestions.start();
await dispatcherMessages.start();
await dayThreads.start();
await quietDigest.start();
await quietReports.start();
sweep.start();
