import {
  type ButtonRow,
  buttonData,
  type DaySnapshot,
  dayHead,
  dayText,
  GOING,
  type HeadPerson,
  NOT_GOING,
  type PresenceCommand,
  text,
} from '@plastic-barrel/channel-kit';
import type { MessageEntity } from 'grammy/types';

/** A head message as the Bot API takes it: plain text, the entities that mark it up, the buttons. */
export interface HeadMessage {
  text: string;
  entities: MessageEntity[];
  rows: ButtonRow[];
}

/** A presence button under the head acts for whoever pressed it: `dp:` and the command. */
export const GROUP_PRESENCE_DATA = /^dp:(staying|coming|break|leaving|skip|dropby)$/;

export function groupPresenceData(command: PresenceCommand): string {
  return `dp:${command}`;
}

/**
 * A text built piece by piece with its entities. Offsets and lengths are in UTF-16 code units,
 * as the Bot API counts them and as JavaScript strings are.
 */
export class Marked {
  text = '';
  readonly entities: MessageEntity[] = [];

  /** Appends `piece`, marked as `type` when given. */
  add(piece: string, type?: 'bold' | 'italic' | 'strikethrough'): this {
    if (type !== undefined && piece !== '') {
      this.entities.push({ type, offset: this.text.length, length: piece.length });
    }
    this.text += piece;
    return this;
  }

  /** Appends a person: a mention when their private chat is linked, so tapping it opens them. */
  person(person: HeadPerson, actors: ReadonlyMap<string, string>): this {
    const actor = person.userId === null ? undefined : actors.get(person.userId);
    return this.mention(actor, person.username);
  }

  /** Appends `name` as a mention of the Telegram user `actor`; plain without a usable id. */
  mention(actor: string | undefined, name: string): this {
    const id = actor === undefined ? Number.NaN : Number(actor);
    if (!Number.isSafeInteger(id) || name === '') return this.add(name);
    this.entities.push({
      type: 'text_mention',
      offset: this.text.length,
      length: name.length,
      user: { id, is_bot: false, first_name: name },
    });
    this.text += name;
    return this;
  }

  /** Appends a text made by `template` around a person, such as "Whiskers is going". */
  around(
    template: (who: string) => string,
    person: HeadPerson,
    actors: ReadonlyMap<string, string>,
  ): this {
    const [before = '', after = ''] = template('\u0000').split('\u0000');
    return this.add(before).person(person, actors).add(after);
  }
}

/** The presence buttons under the head, two rows: they act for whoever presses them. */
function presenceRows(snapshot: DaySnapshot): ButtonRow[] {
  const texts = dayText(snapshot.language);
  const button = (label: string, command: PresenceCommand) => ({
    text: label,
    data: groupPresenceData(command),
  });
  return [
    [
      button(texts.stayingButton, 'staying'),
      button(texts.comingButton, 'coming'),
      button(texts.breakButton, 'break'),
    ],
    [
      button(texts.leavingButton, 'leaving'),
      button(texts.skipButton, 'skip'),
      button(texts.dropbyButton, 'dropby'),
    ],
  ];
}

/**
 * The head message of a Telegram group's day thread, from what the farm said at `now`: the channel
 * kit's `dayHead` as text with entities. The date in bold, a line on how the thread works, then each
 * part with its header in bold: the next visit in bold, visits that are over struck through, people
 * mentioned where their private chat is linked. **I'm going** / **Not going** go under a planned
 * visit and the presence buttons under "Who will be there".
 */
export function headMessage(snapshot: DaySnapshot, now: Date): HeadMessage {
  const head = dayHead(snapshot, now);
  const texts = dayText(snapshot.language);
  const out = new Marked();
  const rows: ButtonRow[] = [];
  out.add(head.title, 'bold').add('\n').add(texts.subtitlePinned, 'italic');
  for (const part of head.parts) {
    out.add('\n\n').add(part.header, 'bold');
    switch (part.part) {
      case 'when_to_go': {
        const visit = part.visit;
        if (visit === null) {
          out.add('\n').add(texts.noNeed);
          break;
        }
        out.add('\n').add(visit.headline, 'bold');
        if (visit.tasks.length > 0) out.add('\n').add(visit.tasks.join(' · '));
        if (visit.going !== null) out.add('\n').around(texts.going, visit.going, snapshot.actors);
        const buttons = text(snapshot.language);
        rows.push([
          { text: buttons.goingButton, data: buttonData(GOING, visit.locationId) },
          { text: buttons.notGoingButton, data: buttonData(NOT_GOING, visit.locationId) },
        ]);
        break;
      }
      case 'visits_today': {
        out.add('\n');
        if (part.times.length === 0) out.add(texts.noVisits);
        part.times.forEach(({ time, kind }, index) => {
          if (index > 0) out.add('  ');
          out.add(time, kind === 'past' ? 'strikethrough' : kind === 'next' ? 'bold' : undefined);
        });
        break;
      }
      case 'who_will_be_there': {
        if (part.people.length === 0) out.add('\n').add(texts.nobody);
        for (const { person, detail } of part.people) {
          out.add('\n').person(person, snapshot.actors).add(` ${detail}`);
        }
        rows.push(...presenceRows(snapshot));
        break;
      }
      case 'farm_now': {
        out.add('\n').add(part.counts);
        if (part.trouble.length > 0) {
          out.add('\n').add(texts.problems(part.trouble.join(', ')), 'bold');
        }
        break;
      }
    }
  }
  return { text: out.text, entities: out.entities, rows };
}

const TIME = /^\d{2}:\d{2}$/;

/**
 * The visit times a head message showed, read back from its entities as `HH:MM`: the ones struck
 * through as over, and the time alone in bold as next.
 */
export function shownTimes(message: { text?: string; entities?: MessageEntity[] }): {
  struck: string[];
  next: string | null;
} {
  const body = message.text ?? '';
  const pieces = (type: string) =>
    (message.entities ?? [])
      .filter((entity) => entity.type === type)
      .map((entity) => body.slice(entity.offset, entity.offset + entity.length))
      .filter((piece) => TIME.test(piece));
  return { struck: pieces('strikethrough'), next: pieces('bold')[0] ?? null };
}
