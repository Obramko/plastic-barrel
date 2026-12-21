import {
  type Clock,
  type FarmRuntime,
  keyDetail,
  localDate,
  type NotificationKind,
  reminderAction,
  TextModelError,
  type TextModelFailure,
} from '@plastic-barrel/core';
import type { AiConnection, AiConnectionRepository, AiConnectionSecrets } from '@plastic-barrel/db';

/** How often the watch looks at the keys: the reminders follow days, the checks a day. */
const DEFAULT_CHECK_MS = 3_600_000;
/** How long after the last check of a key the daily check asks again. */
const CHECK_EVERY_MS = 86_400_000;

const KINDS: readonly NotificationKind[] = ['ai_key_expiring', 'ai_key_rejected'];

export interface AiKeyWatchDeps {
  connections: Pick<
    AiConnectionRepository,
    'list' | 'uses' | 'config' | 'markChecked' | 'markRejected'
  >;
  farm: Pick<FarmRuntime, 'announce' | 'closeAbout' | 'openFarmNotifications'>;
  /** The people who hear of AI keys: those with `settings.manage`. */
  people: () => Promise<string[]>;
  /** Asks the model the check's short question; throws a `TextModelError` when it fails. */
  probe: (config: AiConnectionSecrets) => Promise<void>;
  clock: Clock;
  /** The farm's time zone, which the days of a key's date are counted in. */
  zone: () => Promise<string>;
  checkMs?: number;
  onError: (error: unknown, tap: string) => void;
}

export type CheckOutcome = { ok: true } | { ok: false; failure: TextModelFailure };

/**
 * Watches the AI connections' keys (AI key expiry spec): reminds the people who manage farm
 * settings a month and a week before a key's date, checks once a day each key a use picked, and
 * tells them when the provider rejects one. The notices stay in the app. When the last daily check
 * of a key ran is kept in memory, so a restart may check again sooner than a day.
 */
export class AiKeyWatch {
  readonly #deps: AiKeyWatchDeps;
  readonly #attempts = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: AiKeyWatchDeps) {
    this.#deps = deps;
  }

  start(): void {
    void this.pass();
    this.#timer = setInterval(() => void this.pass(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** One look at every connection: closings, reminders, then the checks that are due. */
  pass(): Promise<void> {
    return this.#run(true);
  }

  /** Records a check's result, manual or daily: a rejected key is told of, a working one ends it. */
  async recordCheck(id: string, outcome: CheckOutcome): Promise<void> {
    const now = this.#deps.clock.now();
    this.#attempts.set(id, now.getTime());
    if (outcome.ok) {
      await this.#deps.connections.markChecked(id, now);
      await this.#close('ai_key_rejected', id, 'key_works');
      return;
    }
    if (outcome.failure !== 'key_rejected') return;
    await this.#deps.connections.markRejected(id, now);
    const connection = (await this.#deps.connections.list()).find((c) => c.id === id);
    if (connection === undefined || connection.keyRejectedAt === null) return;
    if (this.#open('ai_key_rejected', id) !== undefined) return;
    await this.#close('ai_key_expiring', id, 'key_rejected');
    const zone = await this.#deps.zone();
    await this.#announce('ai_key_rejected', connection, localDate(connection.keyRejectedAt, zone));
  }

  /** The key or its date changed: what was told of the old one ends, and the new date is looked at. */
  async keyChanged(id: string): Promise<void> {
    for (const kind of KINDS) await this.#close(kind, id, 'key_replaced');
    this.#attempts.delete(id);
    // A change asks no provider: the person checks the new key on the card.
    await this.#run(false);
  }

  /** The connection or its key is gone. */
  async removed(id: string): Promise<void> {
    for (const kind of KINDS) await this.#close(kind, id, 'connection_removed');
    this.#attempts.delete(id);
  }

  #run(checks: boolean): Promise<void> {
    if (this.#running !== null) return this.#running;
    this.#running = this.#pass(checks).finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #pass(checks: boolean): Promise<void> {
    try {
      const connections = await this.#deps.connections.list();
      const uses = await this.#deps.connections.uses();
      await this.#settleGone(connections);
      const zone = await this.#deps.zone();
      const today = localDate(this.#deps.clock.now(), zone);
      for (const connection of connections) {
        if (!connection.hasKey) continue;
        await this.#remind(connection, today, zone);
        if (checks && [...uses.values()].includes(connection.id) && this.#due(connection)) {
          await this.#check(connection.id);
        }
      }
    } catch (error) {
      this.#deps.onError(error, 'ai-key-watch');
    }
  }

  /** Notices about a connection that is gone, lost its key or its date end. */
  async #settleGone(connections: readonly AiConnection[]): Promise<void> {
    const byId = new Map(connections.map((c) => [c.id, c]));
    for (const kind of KINDS) {
      for (const notice of this.#deps.farm.openFarmNotifications(kind)) {
        const connection = notice.reason === null ? undefined : byId.get(notice.reason);
        if (connection === undefined || !connection.hasKey) {
          await this.#close(kind, notice.reason, 'connection_removed');
        } else if (kind === 'ai_key_expiring' && connection.keyValidUntil === null) {
          await this.#close(kind, notice.reason, 'key_replaced');
        }
      }
    }
  }

  async #remind(connection: AiConnection, today: string, zone: string): Promise<void> {
    // A rejected key has a notice of its own.
    if (connection.keyValidUntil === null || connection.keyRejectedAt !== null) return;
    const open = this.#open('ai_key_expiring', connection.id);
    const action = reminderAction(
      connection.keyValidUntil,
      today,
      open === undefined ? null : { raisedOn: localDate(open.createdAt, zone) },
    );
    if (action === 'none') return;
    if (action === 'renew') await this.#close('ai_key_expiring', connection.id, 'reminded_again');
    await this.#announce('ai_key_expiring', connection, connection.keyValidUntil);
  }

  #due(connection: AiConnection): boolean {
    const last = Math.max(
      connection.checkedAt?.getTime() ?? 0,
      this.#attempts.get(connection.id) ?? 0,
    );
    return this.#deps.clock.now().getTime() - last >= CHECK_EVERY_MS;
  }

  async #check(id: string): Promise<void> {
    const config = await this.#deps.connections.config(id);
    if (config === null) return;
    let outcome: CheckOutcome;
    try {
      await this.#deps.probe(config);
      outcome = { ok: true };
    } catch (error) {
      outcome = {
        ok: false,
        failure: error instanceof TextModelError ? error.failure : 'unreachable',
      };
    }
    await this.recordCheck(id, outcome);
  }

  #open(kind: NotificationKind, id: string) {
    return this.#deps.farm.openFarmNotifications(kind).find((n) => n.reason === id);
  }

  async #close(
    kind: NotificationKind,
    id: string | null,
    reason: 'reminded_again' | 'key_replaced' | 'key_works' | 'key_rejected' | 'connection_removed',
  ): Promise<void> {
    if (id === null) return;
    await this.#deps.farm.closeAbout(kind, null, reason, (n) => n.reason === id);
  }

  async #announce(kind: NotificationKind, connection: AiConnection, date: string): Promise<void> {
    const uses = [...(await this.#deps.connections.uses())]
      .filter(([, connectionId]) => connectionId === connection.id)
      .map(([use]) => use);
    await this.#deps.farm.announce(
      kind,
      connection.id,
      { recipientIds: await this.#deps.people(), toGroupChats: false, toPrivateChats: false },
      { name: connection.name, detail: keyDetail(date, uses) },
    );
  }
}
