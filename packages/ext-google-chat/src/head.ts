import {
  buttonData,
  type DayHead,
  type DaySnapshot,
  dayHead,
  dayText,
  GOING,
  type GroupSettings,
  type HeadPart,
  type HeadPerson,
  NOT_GOING,
  text,
} from '@plastic-barrel/channel-kit';
import { cardButton } from './cards.ts';
import type { CardWidget, ChatMessage } from './chat-types.ts';

export {
  type DayPerson,
  type DayPrinter,
  type DaySnapshot,
  nextVisit,
} from '@plastic-barrel/channel-kit';

/** Text for a card, where `<`, `>` and `&` would read as markup. */
function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** A person as the space names them: a mention when their direct message is linked, else by name. */
function personOf(snapshot: DaySnapshot, person: HeadPerson): string {
  const actor = person.userId === null ? undefined : snapshot.actors.get(person.userId);
  return actor === undefined ? escapeHtml(person.username) : `<${actor}>`;
}

/** The widgets of one part of the head message. */
function widgetsOf(snapshot: DaySnapshot, part: HeadPart): CardWidget[] {
  const texts = dayText(snapshot.language);
  switch (part.part) {
    case 'when_to_go': {
      const visit = part.visit;
      if (visit === null) return [{ textParagraph: { text: `<b>${texts.noNeed}</b>` } }];
      const lines = [
        `<b>${escapeHtml(visit.headline)}</b>`,
        ...(visit.tasks.length === 0 ? [] : [escapeHtml(visit.tasks.join(' · '))]),
        ...(visit.going === null ? [] : [texts.going(personOf(snapshot, visit.going))]),
      ];
      const buttons = text(snapshot.language);
      return [
        { textParagraph: { text: lines.join('<br>') } },
        {
          buttonList: {
            buttons: [
              cardButton({ text: buttons.goingButton, data: buttonData(GOING, visit.locationId) }),
              cardButton({
                text: buttons.notGoingButton,
                data: buttonData(NOT_GOING, visit.locationId),
              }),
            ],
          },
        },
      ];
    }
    case 'visits_today': {
      if (part.times.length === 0) return [{ textParagraph: { text: texts.noVisits } }];
      const shown = part.times.map(({ time, kind }) =>
        kind === 'past' ? `<s>${time}</s>` : kind === 'next' ? `<b>${time}</b>` : time,
      );
      return [{ textParagraph: { text: shown.join('  ') } }];
    }
    case 'who_will_be_there': {
      const lines = part.people.map(
        ({ person, detail }) => `${personOf(snapshot, person)} ${detail}`,
      );
      return [{ textParagraph: { text: lines.length === 0 ? texts.nobody : lines.join('<br>') } }];
    }
    case 'farm_now': {
      const problems =
        part.trouble.length === 0
          ? ''
          : `<br><font color="#d93025">${texts.problems(part.trouble.map(escapeHtml).join(', '))}</font>`;
      return [{ textParagraph: { text: `${escapeHtml(part.counts)}${problems}` } }];
    }
  }
}

/**
 * The head message of a space's day thread (Google spec 8.2), from what the farm said at `now`:
 * the channel kit's `dayHead` as a card. Its text is the date alone: the head is edited all day,
 * and mentions ring only in the text of a new message (Google spec 1.9), so they stay in the card.
 * `extra` adds widgets under a part, such as the presence buttons under "Who will be there".
 */
export function headMessage(
  snapshot: DaySnapshot,
  now: Date,
  extra: Partial<Record<GroupSettings['headParts'][number], CardWidget[]>> = {},
): ChatMessage {
  const head: DayHead = dayHead(snapshot, now);
  const sections = head.parts.map((part) => ({
    header: part.header,
    widgets: [...widgetsOf(snapshot, part), ...(extra[part.part] ?? [])],
  }));
  return {
    text: head.title,
    cardsV2: [
      {
        cardId: 'day',
        card: {
          header: { title: head.title, subtitle: dayText(snapshot.language).subtitle },
          sections:
            sections.length === 0
              ? [{ widgets: [{ textParagraph: { text: head.title } }] }]
              : sections,
        },
      },
    ],
  };
}

/**
 * The visit times a head message showed, read back from its card as `HH:MM`: the ones struck
 * through as over, and the one in bold as next.
 */
export function shownTimes(message: ChatMessage): { struck: string[]; next: string | null } {
  const texts =
    message.cardsV2?.flatMap((card) =>
      card.card.sections.flatMap((section) =>
        section.widgets.flatMap((widget) =>
          'textParagraph' in widget ? [widget.textParagraph.text] : [],
        ),
      ),
    ) ?? [];
  const all = texts.join(' ');
  const struck = [...all.matchAll(/<s>(\d{2}:\d{2})<\/s>/g)].map((match) => match[1] ?? '');
  const next = /<b>(\d{2}:\d{2})<\/b>/.exec(all)?.[1] ?? null;
  return { struck, next };
}
