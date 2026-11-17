import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** What the core did with a report: see `PUT /api/channel-links/{channel}/bot`. */
export type BotReportOutcome = 'stored' | 'unchanged' | 'pending';

/** The core answered, and said no; asking again gets the same answer. */
export class BotReportRefused extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`the server answered ${status}`);
    this.status = status;
  }
}

/** What a channel extension reports of its bot: its account and when its service last called. */
export interface BotReport {
  username: string;
  /** When the channel's service last called the extension (Google spec 6.5). */
  lastEventAt?: Date;
}

/**
 * Tells the core which bot of `channel` people link their chats to, so the web can offer a deep
 * link and a QR code to it (spec 4.8.4b). Needs `channels.link`. Throws `BotReportRefused` for a
 * 4xx answer and a plain error for a 5xx answer; network errors and an aborted `signal` throw as
 * fetch does.
 */
export async function reportBot(
  client: Client,
  channel: string,
  report: BotReport,
  signal?: AbortSignal,
): Promise<BotReportOutcome> {
  const { data, response } = await client.PUT('/api/channel-links/{channel}/bot', {
    params: { path: { channel } },
    body: {
      username: report.username,
      ...(report.lastEventAt === undefined
        ? {}
        : { lastEventAt: report.lastEventAt.toISOString() }),
    },
    ...(signal === undefined ? {} : { signal }),
  });
  if (data !== undefined) return data.outcome;
  if (response.status < 500) throw new BotReportRefused(response.status);
  throw new Error(`the server answered ${response.status}`);
}

export interface AnnounceOptions {
  log: (message: string, error?: unknown) => void;
  /** Each attempt gives up after this long. */
  timeoutMs?: number;
  /** The waits before each retry after a network error, a time-out or a 5xx answer. */
  retryDelaysMs?: readonly number[];
  /** Tests replace the timer. */
  wait?: (ms: number) => Promise<void>;
}

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];

/**
 * Reports the bot without holding up the caller's start: run it in the background. Retries while
 * the core is unreachable or failing, and logs a refusal, a pending change or giving up.
 */
export async function announceBot(
  client: Client,
  channel: string,
  username: string,
  options: AnnounceOptions,
): Promise<void> {
  const { log, timeoutMs = 10_000, retryDelaysMs = RETRY_DELAYS_MS } = options;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      const outcome = await reportBot(
        client,
        channel,
        { username },
        AbortSignal.timeout(timeoutMs),
      );
      if (outcome === 'pending') {
        log(`the server links to another bot until an admin accepts @${username}`);
      }
      return;
    } catch (error) {
      if (error instanceof BotReportRefused) {
        log(
          `the server refused the bot username (${error.status}); the account page shows no link to the bot`,
        );
        return;
      }
      const delay = retryDelaysMs[attempt];
      if (delay === undefined) {
        log('could not report the bot username; the account page shows no link to the bot', error);
        return;
      }
      await wait(delay);
    }
  }
}
