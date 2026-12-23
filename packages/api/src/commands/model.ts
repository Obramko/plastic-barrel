import type { CommandPermission, CommandTexts, Draft, Language, Named } from '@plastic-barrel/core';
import type { Principal } from '../auth/plugin.ts';
import type { FarmBook } from './book.ts';

/** What the rules of an action work with while they take one step. */
export interface CommandContext {
  /** Who asked; everything is read and done with their permissions. */
  person: Principal;
  book: FarmBook;
  /** Does what a button of the app does, through its route. */
  act(request: {
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    url: string;
    body?: object;
  }): Promise<{ status: number; body: unknown }>;
  /** The people who have a permission, by login. */
  holders(permission: CommandPermission): Promise<string[]>;
  texts: CommandTexts;
  now: Date;
  timeZone: string;
  language: Language;
  /** The person's own words; empty once the proposal exists. */
  own: string;
  /** A text they forwarded with them. */
  forwarded: string | null;
}

/** What a button does. */
export type Step =
  /** Changes what is asked for. */
  | { do: 'set'; patch: Record<string, unknown> }
  /** Waits for a typed number or name. */
  | { do: 'type'; what: 'number' | 'name'; text: string }
  /** Does the action, in the way `how` names. */
  | { do: 'run'; how: string }
  /** Turns to another action, when that is what the words meant; `patch` keeps it from asking back. */
  | { do: 'become'; draft: Draft; patch: Record<string, unknown> }
  | { do: 'stop' };

export interface Button {
  label: string;
  /** The answer the farm would give itself. */
  recommended?: boolean;
  /** A step that cannot be taken back. */
  danger?: boolean;
  do: Step;
}

export type Resolution =
  | { kind: 'ask'; text: string; rows: Button[][] }
  | {
      kind: 'card';
      text: string;
      /** What must still hold at the press; when it changed, the person gets a new card. */
      same: string;
      rows: Button[][];
      /** Reminds once of a card nobody answered. */
      remindMs?: number;
    }
  | {
      kind: 'refuse';
      text: string;
      /** It may be possible again in a moment, so a card already shown keeps its buttons. */
      passing?: boolean;
    };

export interface RunResult {
  /**
   * `waiting` until the printer takes it; `again` goes on with another card after `patch`; `kept`
   * when nothing was done and the same card may be answered once more.
   */
  state: 'done' | 'waiting' | 'failed' | 'again' | 'kept';
  text: string;
  /** What was done, for `undo` and `settle`. */
  outcome: unknown;
  /** The button that takes it back. */
  undo?: string;
  patch?: Record<string, unknown>;
}

/** The rules of one action: what it asks, what its card says and what it does. */
export interface ActionHandler<D extends Draft, I extends object> {
  /** Looks up what the words stand for. */
  start(draft: D, ctx: CommandContext): Promise<I>;
  /** The question still open, the card, or why it cannot be done. */
  resolve(input: I, ctx: CommandContext): Promise<Resolution>;
  /** The input with a typed answer to the open question; null when it says nothing to it. */
  typed(input: I, answer: number | Named, ctx: CommandContext): Promise<I | null>;
  /** Whether two `same` of a card mean the same; equal ones by default. */
  holds?(before: string, now: string): boolean;
  run(input: I, how: string, ctx: CommandContext): Promise<RunResult>;
  undo?(outcome: unknown, ctx: CommandContext): Promise<RunResult>;
  /** What became of a `waiting` action; null while it still waits. */
  settle?(outcome: unknown, ctx: CommandContext): Promise<RunResult | null>;
}

/** The first of the permissions the person lacks, as a refusal; null when they have them all. */
export function lacks(
  ctx: CommandContext,
  ...needed: CommandPermission[]
): Extract<Resolution, { kind: 'refuse' }> | null {
  const missing = needed.find((permission) => !ctx.person.permissions.has(permission));
  return missing === undefined ? null : { kind: 'refuse', text: ctx.texts.missing(missing) };
}
