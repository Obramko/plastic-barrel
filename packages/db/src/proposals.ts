import type { Kysely, Selectable } from 'kysely';
import type { Database, ProposalsTable } from './database.ts';

export type ProposalState = ProposalsTable['state'];
export type ProposalMode = ProposalsTable['mode'];

export interface NewProposal {
  action: string;
  mode: ProposalMode;
  /** Ids and numbers; of the message only a name the farm still asks about. */
  input: unknown;
  /** The question or the card, as the person sees it. */
  view: unknown;
  state: ProposalState;
  userId: string;
  channel: string;
  address: string;
  language: string;
  expiresAt: Date;
}

export interface Proposal extends NewProposal {
  id: string;
  revision: number;
  outcome: unknown;
  createdAt: Date;
  changedAt: Date;
  ranAt: Date | null;
  undoneAt: Date | null;
  remindAt: Date | null;
  newsAt: Date | null;
}

export type ProposalChange = Partial<
  Pick<
    Proposal,
    | 'action'
    | 'state'
    | 'input'
    | 'view'
    | 'outcome'
    | 'expiresAt'
    | 'ranAt'
    | 'undoneAt'
    | 'remindAt'
    | 'newsAt'
  >
>;

/** What the farm proposed to people and what came of it (bot commands spec, "Rights and records"). */
export class ProposalRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async create(input: NewProposal, now: Date): Promise<Proposal> {
    const row = await this.#db
      .insertInto('proposals')
      .values({
        action: input.action,
        mode: input.mode,
        input: JSON.stringify(input.input),
        view: JSON.stringify(input.view),
        state: input.state,
        user_id: input.userId,
        channel: input.channel,
        address: input.address,
        language: input.language,
        created_at: now,
        changed_at: now,
        expires_at: input.expiresAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toProposal(row);
  }

  async get(id: string): Promise<Proposal | null> {
    const row = await this.#db
      .selectFrom('proposals')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toProposal(row);
  }

  /**
   * Changes a proposal that is still as the caller saw it; null when it moved on meanwhile. Of two
   * presses at once only one gets the row, so an action runs once.
   */
  async advance(
    id: string,
    from: { revision: number; states: readonly ProposalState[] },
    to: ProposalChange,
    now: Date,
  ): Promise<Proposal | null> {
    const row = await this.#db
      .updateTable('proposals')
      .set((eb) => ({
        revision: eb('revision', '+', 1),
        changed_at: now,
        ...(to.action === undefined ? {} : { action: to.action }),
        ...(to.state === undefined ? {} : { state: to.state }),
        ...(to.input === undefined ? {} : { input: JSON.stringify(to.input) }),
        ...(to.view === undefined ? {} : { view: JSON.stringify(to.view) }),
        ...(to.outcome === undefined
          ? {}
          : { outcome: to.outcome === null ? null : JSON.stringify(to.outcome) }),
        ...(to.expiresAt === undefined ? {} : { expires_at: to.expiresAt }),
        ...(to.ranAt === undefined ? {} : { ran_at: to.ranAt }),
        ...(to.undoneAt === undefined ? {} : { undone_at: to.undoneAt }),
        ...(to.remindAt === undefined ? {} : { remind_at: to.remindAt }),
        ...(to.newsAt === undefined ? {} : { news_at: to.newsAt }),
      }))
      .where('id', '=', id)
      .where('revision', '=', from.revision)
      .where('state', 'in', from.states)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toProposal(row);
  }

  /** The proposals of a channel that changed by themselves after `since`, oldest first. */
  async news(channel: string, since: Date): Promise<Proposal[]> {
    const rows = await this.#db
      .selectFrom('proposals')
      .selectAll()
      .where('channel', '=', channel)
      .where('news_at', '>', since)
      .orderBy('news_at')
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toProposal);
  }

  /** The proposals in a state, the longest there first. */
  async inState(state: ProposalState): Promise<Proposal[]> {
    const rows = await this.#db
      .selectFrom('proposals')
      .selectAll()
      .where('state', '=', state)
      .orderBy('changed_at')
      .execute();
    return rows.map(toProposal);
  }

  /** The proposals to remind their person of by now. */
  async toRemind(now: Date): Promise<Proposal[]> {
    const rows = await this.#db
      .selectFrom('proposals')
      .selectAll()
      .where('remind_at', '<=', now)
      .orderBy('remind_at')
      .execute();
    return rows.map(toProposal);
  }

  /** How many proposals the farm made in a mode after `since`. */
  async countSince(mode: ProposalMode, since: Date): Promise<number> {
    const { count } = await this.#db
      .selectFrom('proposals')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('mode', '=', mode)
      .where('created_at', '>', since)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  /** Deletes the proposals made before a time that never ran. */
  async prune(before: Date): Promise<void> {
    await this.#db
      .deleteFrom('proposals')
      .where('ran_at', 'is', null)
      .where('created_at', '<', before)
      .execute();
  }
}

function toProposal(row: Selectable<ProposalsTable>): Proposal {
  return {
    id: row.id,
    revision: row.revision,
    state: row.state,
    action: row.action,
    mode: row.mode,
    input: row.input,
    view: row.view,
    outcome: row.outcome,
    userId: row.user_id,
    channel: row.channel,
    address: row.address,
    language: row.language,
    createdAt: row.created_at,
    changedAt: row.changed_at,
    expiresAt: row.expires_at,
    ranAt: row.ran_at,
    undoneAt: row.undone_at,
    remindAt: row.remind_at,
    newsAt: row.news_at,
  };
}
