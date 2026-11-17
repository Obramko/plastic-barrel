import {
  type ChannelLink,
  dayText,
  type Language,
  notedText,
  type ParsedPresence,
  type PresenceChange,
  type PresenceCommand,
  parsePresence,
  presenceChange,
  presenceWords,
  pressParams,
  text,
} from '@plastic-barrel/channel-kit';
import { addDays, type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { CHANNEL } from './bot.ts';
import { cardButton, closeDialog, formValue, openDialog } from './cards.ts';
import type { CardWidget, ChatEvent, ChatMessage } from './chat-types.ts';
import { SPACE_PRESENCE_DATA, type SpacePresenceKind, spacePresenceData } from './presence-data.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Location = { id: string; name: string; timeZone: string | null };

/** The names of a presence dialog's inputs. */
const CHOICE = 'choice';
const TIME = 'time';
const LOCATION = 'location';

/** A change of presence someone made with a button in a space. */
export interface SpaceNoted {
  space: ChannelLink;
  /** The private chat of the person who said it. */
  sender: ChannelLink;
  parsed: ParsedPresence;
  change: PresenceChange;
  /** The zone of the location, which the change's times are written in. */
  zone: string;
}

export interface SpacePresenceDeps {
  client: Client;
  clock: Clock;
  /** Called after a change was noted, so the head message follows and the thread hears of it. */
  onNoted?: (noted: SpaceNoted) => Promise<void> | void;
}

/** What a press of a presence button answers: the synchronous answer, and a note for the presser. */
export interface SpacePresenceAnswer {
  answer: ChatMessage | null;
  /** Something only the presser should read, such as a refusal. */
  notice?: string;
}

/** The buttons under "Who will be there" (Google spec 8.3); `location` when the space follows no single one. */
export function presenceButtons(language: Language, location: boolean): CardWidget[] {
  const texts = dayText(language);
  const button = (label: string, kind: SpacePresenceKind) =>
    cardButton({ text: label, data: spacePresenceData(kind, location) });
  return [
    {
      buttonList: {
        buttons: [
          button(texts.stayingButton, 'staying'),
          button(texts.comingButton, 'coming'),
          button(texts.breakButton, 'break'),
          button(texts.leavingButton, 'leaving'),
          button(texts.skipButton, 'skip'),
          button(texts.moreButton, 'more'),
        ],
      },
    },
  ];
}

/** "18:05": the local time in the zone, rounded up to five minutes. */
function clockTime(at: Date, zone: string): string {
  const rounded = new Date(Math.ceil(at.getTime() / 300_000) * 300_000);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(rounded);
}

/**
 * The presence buttons of a space's day thread (Google spec 8.3). Each acts for the person who
 * pressed it, through their own direct message (`?actor=`), with the same core route as the
 * commands `/staying`, `/coming`, `/break`, `/leaving`, `/skip`, `/dropby`, `/free` and `/busy`.
 * A button that needs a time opens a dialog with a few times and a field for another; **More…**
 * opens one with **Dropping by…**, **Have time until…** and **Busy**. When the space follows the
 * whole farm and the farm has several locations, the dialog also asks which one.
 */
export class SpacePresence {
  readonly #deps: SpacePresenceDeps;

  constructor(deps: SpacePresenceDeps) {
    this.#deps = deps;
  }

  /** Whether the data is a presence button's. */
  handles(data: string): boolean {
    return SPACE_PRESENCE_DATA.test(data);
  }

  /** A press of a presence button in `space` by the person whose own chat is `sender`. */
  async press(
    event: ChatEvent,
    space: ChannelLink,
    sender: ChannelLink,
    data: string,
  ): Promise<SpacePresenceAnswer> {
    const match = SPACE_PRESENCE_DATA.exec(data);
    if (match === null) return { answer: null };
    const mode = match[1] ?? '';
    const kind = match[2] as SpacePresenceKind;
    const inDialog = event.isDialogEvent === true;
    const texts = text(sender.language);
    const places = await this.#places();
    if (places === null) return this.#done(inDialog, texts.apiDown);
    const fixed = this.#fixed(space, places.locations);

    if (mode === 's') {
      const locationId = formValue(event, LOCATION) ?? fixed?.id ?? null;
      const location = places.locations.find((place) => place.id === locationId);
      if (location === undefined) return this.#done(true, texts.locationRequired);
      if (kind === 'more') return { answer: closeDialog(texts.questionExpired) };
      const typed = formValue(event, TIME)?.trim() ?? '';
      const chosen = formValue(event, CHOICE) ?? '';
      const words = typed !== '' ? presenceWords(typed) : chosen.split(' ').filter(Boolean);
      if (words.length === 0 && kind !== 'busy' && kind !== 'leaving' && kind !== 'skip') {
        return { answer: closeDialog(texts.typePrompt(kind), 'INVALID_ARGUMENT') };
      }
      const note = await this.#act(space, sender, kind, wordsFor(kind, words), location, places);
      return { answer: closeDialog(note.text, note.ok ? 'OK' : 'INVALID_ARGUMENT') };
    }
    if (kind === 'more') return { answer: this.#moreDialog(sender.language, fixed === null) };
    const asks = mode === 'l' || !['leaving', 'skip', 'busy'].includes(kind);
    if (asks || fixed === null) {
      return { answer: await this.#dialog(sender, kind, fixed, places) };
    }
    const note = await this.#act(space, sender, kind, wordsFor(kind, []), fixed, places);
    if (inDialog) return { answer: closeDialog(note.text) };
    return note.ok ? { answer: null } : { answer: null, notice: note.text };
  }

  /** A dialog's answer that closes it with `note`, or a notice when no dialog is open. */
  #done(inDialog: boolean, note: string): SpacePresenceAnswer {
    return inDialog ? { answer: closeDialog(note) } : { answer: null, notice: note };
  }

  async #places(): Promise<{ locations: Location[]; zoneOf: (place: Location) => string } | null> {
    const [locations, settings] = await Promise.all([
      this.#deps.client.GET('/api/locations'),
      this.#deps.client.GET('/api/settings'),
    ]);
    if (locations.data === undefined || settings.data === undefined) return null;
    const farmZone = settings.data.farm.timeZone;
    return {
      locations: locations.data,
      zoneOf: (place) => place.timeZone ?? farmZone,
    };
  }

  /** The location a press is about without asking: the space's own, or the farm's only one. */
  #fixed(space: ChannelLink, locations: Location[]): Location | null {
    const own = space.settings?.locationId ?? null;
    if (own !== null) return locations.find((place) => place.id === own) ?? null;
    return locations.length === 1 ? (locations[0] ?? null) : null;
  }

  /** Writes the change for the presser and says what was noted, or why not. */
  async #act(
    space: ChannelLink,
    sender: ChannelLink,
    kind: PresenceCommand,
    words: string[],
    location: Location,
    places: { locations: Location[]; zoneOf: (place: Location) => string },
  ): Promise<{ ok: boolean; text: string }> {
    const texts = text(sender.language);
    const parsed = parsePresence(kind, words);
    if (parsed === null) return { ok: false, text: texts.typePrompt(kind) };
    const zone = places.zoneOf(location);
    const now = this.#deps.clock.now();
    const change = presenceChange(parsed, zone, now);
    const by = pressParams(CHANNEL, space, sender, {});
    const { response, error } = await this.#deps.client.POST(
      '/api/channel-links/{channel}/{address}/presence',
      { params: by, body: { ...change, locationId: location.id } },
    );
    if (!response.ok) {
      if (response.status === 403) return { ok: false, text: texts.cannotOperate };
      if (error?.code === 'link_not_found') return { ok: false, text: texts.linkYourOwnChat };
      if (error?.code === 'location_not_found') return { ok: false, text: texts.locationGone };
      return { ok: false, text: texts.apiDown };
    }
    await this.#deps.onNoted?.({ space, sender, parsed, change, zone });
    const several = places.locations.length > 1;
    return {
      ok: true,
      text: notedText(
        sender.language,
        parsed,
        change,
        zone,
        sender.timeZone,
        several ? location.name : null,
        now,
      ),
    };
  }

  /** The dialog of **More…**: three more buttons, each opening its own dialog or acting. */
  #moreDialog(language: Language, location: boolean): ChatMessage {
    const texts = dayText(language);
    const button = (label: string, kind: SpacePresenceKind) =>
      cardButton({ text: label, data: spacePresenceData(kind, location) });
    return openDialog({
      header: { title: texts.more },
      sections: [
        {
          widgets: [
            {
              buttonList: {
                buttons: [
                  button(texts.dropbyButton, 'dropby'),
                  button(texts.freeButton, 'free'),
                  button(texts.busyButton, 'busy'),
                ],
              },
            },
          ],
        },
      ],
    });
  }

  /** The dialog of a button that asks for a time, or for the location. */
  async #dialog(
    sender: ChannelLink,
    kind: PresenceCommand,
    fixed: Location | null,
    places: { locations: Location[]; zoneOf: (place: Location) => string },
  ): Promise<ChatMessage> {
    const day = dayText(sender.language);
    const texts = text(sender.language);
    const zone = places.zoneOf(fixed ?? (places.locations[0] as Location));
    const options = await this.#options(sender, kind, fixed, zone);
    const titles: Record<PresenceCommand, string> = {
      staying: day.stayingButton,
      coming: day.comingButton,
      break: day.breakButton,
      leaving: day.leavingButton,
      skip: day.skipButton,
      dropby: day.dropbyButton,
      free: day.freeButton,
      busy: day.busyButton,
    };
    const widgets: CardWidget[] = [];
    if (fixed === null) {
      widgets.push({
        selectionInput: {
          name: LOCATION,
          label: day.location,
          type: 'DROPDOWN',
          items: places.locations.map((place, index) => ({
            text: place.name,
            value: place.id,
            ...(index === 0 ? { selected: true } : {}),
          })),
        },
      });
    }
    if (options.length > 0) {
      widgets.push({
        selectionInput: {
          name: CHOICE,
          label: day.chooseTime,
          type: 'RADIO_BUTTON',
          items: options.map((option, index) => ({
            text: option.label,
            value: option.words.join(' '),
            ...(index === 0 ? { selected: true } : {}),
          })),
        },
      });
    }
    if (kind !== 'skip' && kind !== 'busy') {
      widgets.push({
        textInput: {
          name: TIME,
          label: day.otherTime,
          type: 'SINGLE_LINE',
          hintText: kind === 'coming' || kind === 'dropby' ? '18:00-21:00' : '20:00',
        },
      });
    }
    widgets.push({
      buttonList: {
        buttons: [cardButton({ text: texts.doneButton, data: `dps:${kind}` })],
      },
    });
    return openDialog({
      header: { title: titles[kind].replace(/…$/, '') },
      sections: [{ widgets }],
    });
  }

  /** The times a dialog offers for a command, as words of its grammar. */
  async #options(
    sender: ChannelLink,
    kind: PresenceCommand,
    fixed: Location | null,
    zone: string,
  ): Promise<Array<{ label: string; words: string[] }>> {
    const texts = text(sender.language);
    const now = this.#deps.clock.now();
    const later = (minutes: number) => clockTime(new Date(now.getTime() + minutes * 60_000), zone);
    switch (kind) {
      case 'staying': {
        const lateEnough = later(120) > later(0) && later(120) < '23:00';
        return [
          { label: texts.optionMore60, words: [later(60)] },
          { label: texts.optionMore120, words: [later(120)] },
          ...(lateEnough ? [{ label: texts.optionUntil('23:00'), words: ['23:00'] }] : []),
        ];
      }
      case 'break':
        return [
          { label: texts.optionFor30, words: [later(30)] },
          { label: texts.optionFor60, words: [later(60)] },
        ];
      case 'free':
        return [
          { label: texts.optionFor60, words: [later(60)] },
          { label: texts.optionFor120, words: [later(120)] },
        ];
      case 'leaving':
        return [
          { label: texts.optionNow, words: ['now'] },
          { label: texts.optionIn30, words: [later(30)] },
          { label: texts.optionIn60, words: [later(60)] },
        ];
      case 'skip':
        return [
          { label: texts.optionToday, words: ['today'] },
          { label: texts.optionTodayAfternoon, words: ['today', 'afternoon'] },
        ];
      case 'coming':
      case 'dropby':
        return fixed === null ? [] : this.#hours(sender, fixed, zone);
      case 'busy':
        return [];
    }
  }

  /** Today's hours to offer: the person's own at the location, else its staffed hours. */
  async #hours(
    sender: ChannelLink,
    location: Location,
    zone: string,
  ): Promise<Array<{ label: string; words: string[] }>> {
    const texts = text(sender.language);
    const today = localDate(this.#deps.clock.now(), zone);
    const start = localToInstant(today, '00:00', zone);
    const end = localToInstant(addDays(today, 1), '00:00', zone);
    const { data } = await this.#deps.client.GET('/api/presence', {
      params: {
        query: { locationId: location.id, from: start.toISOString(), to: end.toISOString() },
      },
    });
    const range = (stretch: { from: string; to: string }) => {
      const from = clockTime(new Date(Math.max(Date.parse(stretch.from), start.getTime())), zone);
      const to = clockTime(new Date(Math.min(Date.parse(stretch.to), end.getTime())), zone);
      return { from, to: to === '00:00' ? '23:59' : to };
    };
    const own = (data ?? []).filter((stretch) => stretch.userId === sender.userId);
    const staffed = (data ?? []).filter((stretch) => stretch.userId === null);
    return (own.length > 0 ? own : staffed).slice(0, 3).map((stretch) => {
      const { from, to } = range(stretch);
      return {
        label: own.length > 0 ? texts.optionUsual(from, to) : texts.optionStaffed(from, to),
        words: ['today', `${from}-${to}`],
      };
    });
  }
}

/** The words a command takes when the button says them: leaving now, not coming today, busy. */
function wordsFor(kind: PresenceCommand, words: string[]): string[] {
  if (words.length > 0) return words;
  if (kind === 'leaving') return ['now'];
  if (kind === 'skip') return ['today'];
  return [];
}
