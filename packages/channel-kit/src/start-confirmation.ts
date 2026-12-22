import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { Answer, ButtonRow } from './controls.ts';
import { type ChannelLink, pressParams } from './links.ts';
import { endTime, type Language, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Decision =
  paths['/api/scheduler/decisions']['get']['responses'][200]['content']['application/json']['decisions'][number];

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A press of a confirmation button: `pb:cs:<printer id>:o` confirms this time only,
 * `pb:cs:<printer id>:s` also saves the filament compatibility. The start's `waitId` follows, so an
 * old message confirms nothing but what it showed. 55 bytes, within Telegram's 64.
 */
export const CONFIRM_DATA = new RegExp(`^pb:cs:(${ID}):([os])(?::([0-9a-f]{8}))?$`);
export const confirmButtonData = (printerId: string, save: boolean, waitId?: string): string =>
  `pb:cs:${printerId}:${save ? 's' : 'o'}${waitId === undefined ? '' : `:${waitId}`}`;

export interface StartConfirmationOptions {
  client: Client;
  /** The channel whose chats ask, such as `telegram`. */
  channel: string;
  clock: Clock;
  /** The web app's address, for a link to each printer's page; none without it. */
  webUrl?: string;
  onError?: (error: unknown) => void;
}

/** A start that waits for a person and has none yet. */
function waits(decision: Decision): boolean {
  return (
    decision.outcome === 'waiting' &&
    decision.start !== null &&
    decision.start.confirmation === null
  );
}

/** Why a start waits, one phrase per reason, in the chat's language. */
function reasonsOf(language: Language, decision: Decision): string[] {
  const texts = text(language);
  const start = decision.start;
  if (start === null) return [];
  return start.awaitsConfirmation.flatMap((reason) => {
    if (reason === 'block') return texts.confirmBlock;
    if (reason === 'pause_change') return texts.confirmPauseChange;
    if (reason === 'filament_not_linked') {
      const slots = start.notLinkedSlots ?? [];
      if (slots.length === 0) return texts.confirmNotLinkedPlain;
      return slots.map(({ tool, filamentName, filamentProfileName }) =>
        filamentName === null
          ? texts.confirmNotOnList(filamentProfileName, tool)
          : texts.confirmNotLinked(filamentName, filamentProfileName),
      );
    }
    const spool = start.loadedSpool;
    const heads = (start.loadedTools ?? []).map(
      (head) => `T${head.tool}: ${head.spool?.label ?? head.untracked ?? texts.confirmNoSpool}`,
    );
    return texts.confirmUnmapped(
      start.unmappedSlots.map((slot) => slot.filamentProfileName),
      heads.length > 0 ? heads.join('; ') : spool === null ? texts.confirmNoSpool : spool.label,
    );
  });
}

/** Whether the start waits with a filament the farm knows and its profile is not linked to. */
function unlinkedFilament(decision: Decision): boolean {
  return (decision.start?.notLinkedSlots ?? []).some((slot) => slot.filamentId !== null);
}

/**
 * What "Save this compatibility" links, in the chat's language, for each profile whose closest
 * earlier one has links: all of those when the loaded filament is among them, else that filament
 * alone, with a warning everyone sees. For a profile with other links it is the loaded one alone. Only the filament a head prints first is on it now, so a later
 * one of a pause is left out, as the core leaves it out.
 */
function linkLines(language: Language, decision: Decision, mayMap: boolean): string[] {
  const texts = text(language);
  const start = decision.start;
  const lines = (start?.unmappedSlots ?? []).flatMap(({ slot, tool = null, suggestion }) => {
    if (suggestion?.filaments === undefined || slot !== (tool ?? 0)) return [];
    const head = start?.loadedTools?.find((one) => one.tool === tool);
    const loaded = (head === undefined ? start?.loadedSpool : head.spool)?.filamentId ?? null;
    if (loaded === null) return [];
    const names = suggestion.filaments.map((filament) => filament.name);
    if (suggestion.filamentIds.includes(loaded)) {
      return mayMap ? [texts.confirmLinksAll(names, suggestion.from.name)] : [];
    }
    return [
      texts.confirmOtherFilament(names, suggestion.from.name),
      ...(mayMap ? [texts.confirmLinksLoaded] : []),
    ];
  });
  if (mayMap && unlinkedFilament(decision)) lines.push(texts.confirmLinksLoaded);
  return [...new Set(lines)];
}

/** The longest text Telegram shows as the answer to a press. */
const NOTICE_MAX = 200;

/** What the bot says: a text and the buttons under it. */
export interface Reply {
  text: string;
  rows: ButtonRow[];
}

/**
 * Start confirmation in any channel (M3 plan Task 7.6). `/confirm` lists the starts the scheduler
 * reserved that wait for a person, with why and a link to each printer's page, and a button for
 * each; `/confirm <printer>` confirms that printer's start for this print only. A start waiting
 * because its filament profile is not linked to the filament loaded gets two buttons: "This time only" and, for
 * a user with `filaments.map`, "Save this compatibility".
 *
 * Buttons follow the permissions of the person who reads: one without `printers.operate` sees the
 * list without buttons. A press acts for the person who pressed and the core checks their
 * permissions again.
 */
export class StartConfirmation {
  readonly #options: StartConfirmationOptions;

  constructor(options: StartConfirmationOptions) {
    this.#options = options;
  }

  /** Asks the core to confirm, for the sender; the answer says how it went. */
  async #confirm(
    chat: ChannelLink,
    sender: ChannelLink,
    printerId: string,
    save: boolean,
    waitId?: string,
  ): Promise<Answer & { linked: string[] }> {
    try {
      const { data, response, error } = await this.#options.client.POST(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/start-confirmation',
        {
          params: pressParams(this.#options.channel, chat, sender, { printerId }),
          body: { saveCompatibility: save, ...(waitId === undefined ? {} : { waitId }) },
        },
      );
      return {
        ok: response.ok,
        status: response.status,
        code: error?.code,
        // A server older than the bot gives no names.
        linked: [...new Set((data?.linked ?? []).map((link) => link.filamentName))].filter(
          (name) => name !== undefined,
        ),
      };
    } catch (error) {
      this.#options.onError?.(error);
      return { ok: false, status: 0, code: undefined, linked: [] };
    }
  }

  /** What the bot says when the core refused a confirmation. */
  #refusal(language: Language, answer: Answer, save: boolean, sender: ChannelLink): string {
    const texts = text(language);
    if (answer.status === 403) {
      return save && sender.permissions.includes('printers.operate')
        ? texts.cannotMap
        : texts.cannotConfirm;
    }
    if (answer.code === 'link_not_found') return texts.notLinked;
    if (answer.code === 'printer_not_found') return texts.printerGone;
    if (answer.code === 'nothing_to_confirm') return texts.nothingToConfirmAnswer;
    if (answer.code === 'start_changed') return texts.startChangedAnswer;
    return texts.apiDown;
  }

  /** The list of waiting starts and its buttons, for a reader with `sender`'s permissions. */
  #listOf(
    language: Language,
    timeZone: string,
    sender: ChannelLink,
    waiting: Array<{ name: string; decision: Decision }>,
  ): Reply {
    const texts = text(language);
    const now = this.#options.clock.now().toISOString();
    const lines: string[] = [texts.confirmHeader];
    const rows: ButtonRow[] = [];
    const mayConfirm = sender.permissions.includes('printers.operate');
    const mayMap = sender.permissions.includes('filaments.map');
    for (const { name, decision } of waiting) {
      const start = decision.start;
      if (start === null) continue;
      const heat = texts.atTime(endTime(language, timeZone, String(start.heatAt), now));
      lines.push(texts.confirmLine(name, start.plateName ?? '?', heat));
      const said = [
        ...reasonsOf(language, decision),
        ...linkLines(language, decision, mayConfirm && mayMap),
      ];
      for (const line of said) lines.push(`  · ${line}`);
      if (this.#options.webUrl !== undefined) {
        lines.push(`  ${this.#options.webUrl}/printers/${decision.printerId}`);
      }
      if (!mayConfirm) continue;
      const label = (button: string) => texts.printerButton(name, button);
      const linkable =
        start.awaitsConfirmation.includes('filament_unmapped') || unlinkedFilament(decision);
      if (linkable) {
        rows.push([
          {
            text: label(texts.confirmOnceButton),
            data: confirmButtonData(decision.printerId, false, start.waitId),
          },
          ...(mayMap
            ? [
                {
                  text: label(texts.confirmSaveButton),
                  data: confirmButtonData(decision.printerId, true, start.waitId),
                },
              ]
            : []),
        ]);
      } else {
        rows.push([
          {
            text: label(texts.confirmButton),
            data: confirmButtonData(decision.printerId, false, start.waitId),
          },
        ]);
      }
    }
    return { text: lines.join('\n'), rows };
  }

  /**
   * The answer to `/confirm <asked>` in `chat`, sent by `sender` (the chat itself in a private chat,
   * the presser's own private chat in a group, null when they have none).
   */
  async command(chat: ChannelLink, sender: ChannelLink | null, asked: string): Promise<Reply> {
    const texts = text(chat.language);
    const plain = (message: string): Reply => ({ text: message, rows: [] });
    if (sender === null) return plain(texts.linkYourOwnChat);
    if (!sender.permissions.includes('printers.view')) return plain(texts.noPrinters);
    const [printers, decisions] = await Promise.all([
      this.#options.client.GET('/api/printers'),
      this.#options.client.GET('/api/scheduler/decisions'),
    ]);
    if (printers.data === undefined || decisions.data === undefined) return plain(texts.apiDown);
    const names = new Map(printers.data.map((printer) => [printer.id, printer.name]));
    const wanted = asked.trim();
    if (wanted !== '') {
      const printer = printers.data.find(
        (candidate) => candidate.name.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
      );
      if (printer === undefined) {
        const all = printers.data.map((candidate) => candidate.name).sort();
        return plain(texts.unknownPrinter(wanted, all));
      }
      if (!sender.permissions.includes('printers.operate')) return plain(texts.cannotConfirm);
      const answer = await this.#confirm(chat, sender, printer.id, false);
      if (answer.ok) return plain(texts.confirmedNamed(printer.name));
      if (answer.code === 'nothing_to_confirm') return plain(texts.nothingToConfirm(printer.name));
      return plain(this.#refusal(chat.language, answer, false, sender));
    }
    const waiting = decisions.data.decisions
      .filter(waits)
      .map((decision) => ({ name: names.get(decision.printerId) ?? '?', decision }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (waiting.length === 0) return plain(texts.confirmNone);
    return this.#listOf(chat.language, chat.timeZone, sender, waiting);
  }

  /**
   * A press of a confirmation button: whether it went through and what to tell the person who
   * pressed, in their language.
   */
  async press(
    chat: ChannelLink,
    sender: ChannelLink,
    printerId: string,
    save: boolean,
    waitId?: string,
  ): Promise<{ ok: boolean; notice: string }> {
    const texts = text(sender.language);
    if (!sender.permissions.includes('printers.operate')) {
      return { ok: false, notice: texts.cannotConfirm };
    }
    if (save && !sender.permissions.includes('filaments.map')) {
      return { ok: false, notice: texts.cannotMap };
    }
    const answer = await this.#confirm(chat, sender, printerId, save, waitId);
    if (!answer.ok) {
      return { ok: false, notice: this.#refusal(sender.language, answer, save, sender) };
    }
    if (!save) return { ok: true, notice: texts.confirmedAnswer };
    const named = texts.confirmedLinkedAnswer(answer.linked);
    const fits = answer.linked.length > 0 && named.length <= NOTICE_MAX;
    return { ok: true, notice: fits ? named : texts.confirmedSavedAnswer };
  }
}
