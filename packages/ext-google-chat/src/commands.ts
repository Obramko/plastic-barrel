import type { ChatMessage } from './chat-types.ts';

/**
 * The command ids to enter in the Chat app's configuration, one per command the Telegram bot reads
 * (Google spec 7.6). Chat sends a listed slash command with its id; the guide prints this table.
 */
export const COMMAND_IDS = {
  status: 1,
  help: 2,
  link: 3,
  unlink: 4,
  confirm: 5,
  quiet: 6,
  leaving: 7,
  break: 8,
  staying: 9,
  coming: 10,
  dropby: 11,
  free: 12,
  busy: 13,
  skip: 14,
} as const;

export type CommandName = keyof typeof COMMAND_IDS;

const BY_ID = new Map<string, CommandName>(
  Object.entries(COMMAND_IDS).map(([name, id]) => [String(id), name as CommandName]),
);

/** A command a person sent: its name and what follows it. */
export interface Command {
  name: string;
  args: string;
}

/**
 * The command in a message: a slash command the console lists, by its id, or a typed one the
 * console does not list, read from the text (`/staying 23:00`). The text without the app's mention
 * (`argumentText`) is read first. Null for plain text.
 */
export function commandOf(message: ChatMessage | undefined): Command | null {
  if (message === undefined) return null;
  const text = (message.argumentText ?? message.text ?? '').trim();
  const typed = /^\/([A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(text);
  const listed = message.slashCommand?.commandId;
  if (listed !== undefined) {
    const name = BY_ID.get(listed);
    if (name === undefined) return null;
    // A listed command's arguments follow its name in the text, or stand alone in argumentText.
    const args = typed !== null ? (typed[2] ?? '') : text;
    return { name, args: args.trim() };
  }
  if (typed === null) return null;
  return { name: (typed[1] ?? '').toLowerCase(), args: (typed[2] ?? '').trim() };
}

/** The command of an `APP_COMMAND` event (a quick command), by its id; null for one not listed. */
export function appCommandOf(metadata: { appCommandId: number } | undefined): Command | null {
  if (metadata === undefined) return null;
  const name = BY_ID.get(String(metadata.appCommandId));
  return name === undefined ? null : { name, args: '' };
}
