import {
  Apologies,
  announceBot,
  asksAiOf,
  beatOnFarmAnswers,
  DispatcherMessages,
  describeError,
  detailsRunOf,
  EventsClient,
  Farewells,
  farmPublicUrl,
  farmStartsNextOf,
  Heartbeat,
  healthFile,
  isDanger,
  latestNotificationsOf,
  locationNameOf,
  Notifier,
  QuietReports,
  ShiftEndQuestionMessages,
  Sweep,
  VisitMessages,
  waitingRunsOf,
} from '@plastic-barrel/channel-kit';
/**
 * Telegram extension entry point: `node packages/ext-telegram/src/main.ts`. Configuration comes from
 * the environment (see config.ts and CONTRIBUTING.md).
 */
import { systemClock } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { createBot } from './bot.ts';
import { notifierOutbox } from './clear-buttons.ts';
import { setChatMenus, setCommandMenus } from './commands.ts';
import { loadConfig, replacedVariableWarnings, type TelegramConfig } from './config.ts';
import { DayReplies, LeftOut } from './day-replies.ts';
import { DayThreads, isHead } from './day-thread.ts';
import { pollingBeats } from './heartbeat.ts';
import { LinkCache } from './links.ts';
import { pictureFrom } from './picture.ts';
import { ProposalMessages } from './proposals.ts';
import { QuietSends } from './quiet.ts';
import { ChannelRecord } from './record.ts';
import { cannotEdit, visitOutbox } from './reminders.ts';
import { rowsOutbox } from './shift-end-question.ts';

/** Linked chats, their permissions and languages, and the group window are re-read at least this often. */
const LINKS_TTL_MS = 60_000;
/**
 * How often the core is asked which visit reminders and next-visit messages are due; one is at most
 * this late.
 */
const REMINDERS_POLL_MS = 30_000;

let config: TelegramConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(`[telegram] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

/**
 * The only way this process writes to its output. Bot API errors quote request URLs, which contain
 * the bot token, so every line is redacted; the API token never reaches it either.
 */
function log(message: string, error?: unknown): void {
  const detail = error === undefined ? '' : `: ${describeError(error)}`;
  console.error(
    `[telegram] ${message}${detail}`
      .replaceAll(config.botToken, '<bot-token>')
      .replaceAll(config.apiToken, '<api-token>'),
  );
}

for (const warning of replacedVariableWarnings(process.env)) log(warning);

process.on('unhandledRejection', (error) => {
  log('unexpected failure', error);
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  log('unexpected failure', error);
  process.exit(1);
});

const client = createPlasticBarrelClient(config.apiUrl, { token: config.apiToken });
// The container's healthcheck reads this: the bot keeps polling Telegram and the farm answers it.
const heartbeat = new Heartbeat({
  file: healthFile('telegram'),
  signals: ['telegram', 'farm'],
  clock: systemClock,
  onError: (error) => log('could not write the heartbeat', error),
});
beatOnFarmAnswers(client, heartbeat);
// Links in messages go to the farm's public address as the server reports it when the bot starts.
const webUrl = await farmPublicUrl(client).catch((error: unknown) => {
  log('could not read the farm’s public address; messages go without links', error);
  return null;
});
const links = new LinkCache(client, LINKS_TTL_MS);
// Messages to a private chat in its user's quiet hours go out without a sound (spec 4.8.3a).
const quiet = new QuietSends(links, systemClock);
// What the bot sends and what people press go to the record (notifications plan R2).
const record = new ChannelRecord({
  client,
  silenced: (address, messageId) => quiet.wasSilent(address, messageId),
  onError: (error) => log('could not write to the record of sent messages', error),
});
// What the farm proposed to people who wrote a command, and what came of it (bot commands spec).
const proposals: ProposalMessages = new ProposalMessages({
  client,
  links,
  clock: systemClock,
  api: () => bot.api,
  record,
  onError: (error) => log('could not show what became of a command', error),
});
/** The bot's own Telegram id, known once it signed in. */
let botId: number | null = null;
const bot = createBot({
  token: config.botToken,
  ...(config.apiRoot === null ? {} : { apiRoot: config.apiRoot }),
  client,
  links,
  onOnMyWayChange: async () => {
    await Promise.all([visits.refresh(), dayThreads.refresh()]);
  },
  // A change of presence shows in the day threads' heads; one said with a group's button leaves a
  // trace in that group.
  onPresenceNoted: async (noted) => {
    void dayThreads.refresh();
    if (noted.origin === null) return;
    const group = await links.get(noted.origin);
    if (group !== null) await replies.noted({ ...noted, space: group, sender: noted.chat });
  },
  onGroupOnMyWay: (group, sender, going) => replies.onMyWay(group, sender, going),
  proposals,
  onShiftEndAnswer: () => shiftEndQuestions.refresh(),
  // The notifier and the visit messages sent the clear and spool buttons, so they take them off.
  buttons: {
    show: async (address, messageId, id, rows) =>
      (await notifier.show(address, messageId, id, rows)) ||
      visits.show(address, messageId, id, rows),
    finish: async (address, messageId, id, done) =>
      (await notifier.finish(address, messageId, id, done)) ||
      visits.finish(address, messageId, id, done),
    // A number typed as a reply to "say how many parts were rejected" answers its run.
    detailsRunAt: (address, messageId) => notifier.detailsRunAt(address, messageId),
  },
  subjectAt: (address, messageId) => notifier.subjectAt(address, messageId),
  picture: pictureFrom(config),
  ...(webUrl === null ? {} : { webUrl }),
  record,
  quiet,
  onError: (error) => log('command failed', error),
});
// A group with a day thread has a pinned head message that shows when to go (F180).
const dayThreads = new DayThreads({
  client,
  links,
  api: bot.api,
  botId: () => botId,
  record,
  clock: systemClock,
  pollMs: REMINDERS_POLL_MS,
  onError: (error) => log('could not keep a day thread', error),
});
// What a group's day thread hears, by its settings (Google spec 8.4).
const replies = new DayReplies({
  links,
  api: bot.api,
  threads: dayThreads,
  locationName: locationNameOf(client),
  clock: systemClock,
  record,
  onError: (error) => log('could not reply in a day thread', error),
});
// The evening and morning reports of quiet hours (release spec 5.5): in the day's thread of a group
// that has one, else a message of its own. The evening one opens the quiet, so it makes no sound.
const quietReports = new QuietReports({
  client,
  links,
  channel: 'telegram',
  send: (link, text, kind) => {
    const head = link.settings?.dayThread === 'on' ? dayThreads.headOf(link.address) : null;
    return bot.api.sendMessage(link.address, text, {
      ...(head === null
        ? {}
        : { reply_parameters: { message_id: head, allow_sending_without_reply: true } }),
      ...(kind === 'evening' ? { disable_notification: true } : {}),
    });
  },
  clock: systemClock,
  onError: (error) => log('could not send a report of quiet hours', error),
});
// Who is owed an apology after their farewell (notifications design 5.8).
const apologies = new Apologies(systemClock);
const notifier = new Notifier({
  apologies,
  links,
  ...notifierOutbox(bot.api),
  locationName: locationNameOf(client),
  waitingRuns: waitingRunsOf(client),
  farmStartsNext: farmStartsNextOf(client),
  detailsRun: detailsRunOf(client),
  explains: true,
  asksAi: asksAiOf(client),
  ...(webUrl === null ? {} : { webUrl }),
  record,
  skips: (link, event) => replies.skipsNotification(link, event),
  onError: (error) => log('could not send a notification', error),
});
// One message per chat and visit (notifications design 5); a day thread gets the call as a reply.
const visits = new VisitMessages({
  apologies,
  client,
  farmStartsNext: farmStartsNextOf(client),
  channel: 'telegram',
  links,
  ...((base) => ({ ...base, ...replies.visits(base) }))(visitOutbox(bot.api)),
  pollMs: REMINDERS_POLL_MS,
  record,
  // A visit message a day thread leaves out is no failure.
  onError: (error) => {
    if (!(error instanceof LeftOut)) log('could not keep a visit message', error);
  },
});
bot.api.config.use(pollingBeats(heartbeat));
// The goodbye when the farm needs nothing more from a person that day (notifications design 5.8).
const farewells = new Farewells({
  apologies,
  client,
  channel: 'telegram',
  links,
  ...visitOutbox(bot.api),
  pollMs: REMINDERS_POLL_MS,
  record,
  clock: systemClock,
  onError: (error) => log('could not say goodbye', error),
});
// Free printers for the people who start prints, one silent message per visit (notifications 8).
const dispatcherMessages = new DispatcherMessages({
  client,
  channel: 'telegram',
  ...visitOutbox(bot.api),
  pollMs: REMINDERS_POLL_MS,
  record,
  onError: (error) => log('could not tell the dispatchers of free printers', error),
});
// A chat that removes messages already sent loses the ones with nothing to close a day later.
const sweep = new Sweep({
  record,
  links,
  notifications: latestNotificationsOf(client),
  remove: (address, messageId) => bot.api.deleteMessage(address, messageId),
  gone: cannotEdit,
  isHead,
  clock: systemClock,
  onError: (error) => log('could not remove an old message', error),
});
const shiftEndQuestions = new ShiftEndQuestionMessages({
  client,
  channel: 'telegram',
  links,
  ...rowsOutbox(bot.api),
  pollMs: REMINDERS_POLL_MS,
  record,
  onError: (error) => log('could not ask until when', error),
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
  // Someone said they are on the way, maybe on the web: the visit messages say so at once.
  onOnMyWay: () => {
    void visits.refresh();
    void dayThreads.refresh();
  },
  // The forecast of the visits changed (and once on every connect): the planned visit may move.
  onVisits: () => {
    void visits.refresh();
    // The day thread's head follows the forecast at its next look: on a busy farm the forecast
    // changes many times a minute.
  },
  onError: (error) => log('event stream problem', error),
});

let stopping = false;
async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`shutting down (${reason})`);
  for (const [name, stop] of [
    ['polling', () => (bot.isRunning() ? bot.stop() : Promise.resolve())],
    ['event stream', () => events.stop()],
    ['visit messages', () => visits.stop()],
    ['farewells', () => farewells.stop()],
    ['questions until when', () => shiftEndQuestions.stop()],
    ['proposals', () => proposals.stop()],
    ['dispatcher messages', () => dispatcherMessages.stop()],
    ['day threads', () => dayThreads.stop()],
    ['the sweep of old messages', () => sweep.stop()],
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
  process.exit(exitCode);
}
process.on('SIGINT', () => void shutdown('SIGINT', 0));
process.on('SIGTERM', () => void shutdown('SIGTERM', 0));

let username: string;
try {
  const me = await bot.api.getMe();
  username = me.username;
  botId = me.id;
  log(`signed in to Telegram as @${username}`);
} catch (error) {
  log('could not reach Telegram', error);
  process.exit(1);
}
bot.start({ onStart: () => log('polling for messages') }).catch((error: unknown) => {
  // grammY gives up on 401 (token revoked) and 409 (another instance polls with this token).
  log('polling stopped', error);
  void shutdown('polling error', 1);
});
// The messages sent before a restart are edited as before: a notification that closes marks them.
try {
  const sentBefore = await record.editable();
  dayThreads.restore(sentBefore);
  proposals.restore(sentBefore);
  const { data: recent } = await client.GET('/api/notifications', {
    params: { query: { limit: 500 } },
  });
  await notifier.restore(sentBefore, recent ?? []);
} catch (error) {
  log('could not restore the messages sent before', error);
}
await events.start();
log(`following events from ${config.apiUrl}`);
// Reported in the background, so visit reminders do not wait for the core to answer. Without the
// report the account page offers only the code to type.
void announceBot(client, 'telegram', username, { log });
void setCommandMenus(bot.api, { log });
// A linked chat's menu follows its link's language; a language changed later applies on restart.
links
  .all()
  .then((chats) => setChatMenus(bot.api, chats, { log }))
  .catch((error: unknown) => log('could not read the linked chats for their menus', error));
await visits.start();
await farewells.start();
await shiftEndQuestions.start();
await proposals.start();
await dispatcherMessages.start();
await dayThreads.start();
await quietReports.start();
sweep.start();
