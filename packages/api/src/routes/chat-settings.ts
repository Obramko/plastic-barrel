import { DEFAULT_QUIET_MODES, GROUP_SHELVES, quietModesOf } from '@plastic-barrel/core';
import Type, { type Static } from 'typebox';

const Delivery = Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]);
const Shelves = Type.Object(
  { now: Delivery, visit: Delivery, dispatcher: Delivery },
  { additionalProperties: false },
);
/**
 * What one chat gets of the notifications (release spec 5.2): a delivery per shelf, and single
 * kinds apart from their shelf.
 */
export const ChatRouting = Type.Object(
  {
    shelves: Type.Object({
      now: Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]),
      visit: Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]),
      dispatcher: Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]),
    }),
    kinds: Type.Record(
      Type.String(),
      Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]),
    ),
  },
  {
    description:
      'What the chat gets of each shelf of notifications and of single kinds, resolved: a private chat from its person’s values, else the farm’s, a group chat from its own settings (release spec 5.2 to 5.4). `ring` sends with a sound where the kind rings, a kind set to `ring` always rings; `silent` sends without one; `off` sends nothing.',
  },
);
const Mode = Type.Union([Type.Literal('as_day'), Type.Literal('silent'), Type.Literal('report')]);
export const QuietModesBody = Type.Object(
  { now: Mode, visit: Mode, dispatcher: Mode },
  {
    description:
      'What each shelf does inside quiet hours (release spec 5.5): `as_day` goes out as by day, `silent` without a sound, `report` sends nothing and goes into the morning report.',
  },
);
const QuietHhmm = Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' });
/** A group chat's quiet hours (release spec 5.4, 5.5). */
export const GroupQuiet = Type.Object(
  {
    weekly: Type.Array(
      Type.Object({
        day: Type.Integer({ minimum: 1, maximum: 7, description: 'ISO weekday, 1 is Monday.' }),
        from: QuietHhmm,
        to: { ...QuietHhmm, description: 'At or before `from` the window ends the next day.' },
      }),
      { description: 'At most one window per weekday, in the farm’s time zone. Default none.' },
    ),
    dangerRings: Type.Boolean({
      description: 'Whether danger to the hardware still rings in the window. Default true.',
    }),
    modes: QuietModesBody,
    evening: Type.Boolean({
      description: 'Whether the group gets the evening report at the start of each window.',
    }),
    morning: Type.Boolean({
      description: 'Whether the group gets the morning report at the end of each window.',
    }),
  },
  { additionalProperties: false },
);
export const DEFAULT_GROUP_QUIET: Static<typeof GroupQuiet> = {
  weekly: [],
  dangerRings: true,
  modes: { ...DEFAULT_QUIET_MODES },
  evening: false,
  morning: false,
};
const Kinds = Type.Record(Type.String({ pattern: '^[a-z_]+$' }), Delivery, {
  description:
    'Single kinds the group gets apart from their shelf, by kind, such as `{"printer_offline": "silent"}`; `GET /api/notification-routing` lists the kinds.',
});

const Reply = Type.Union([
  Type.Literal('time_to_go'),
  Type.Literal('danger'),
  Type.Literal('printer_notifications'),
  Type.Literal('presence_trace'),
]);
const HeadPart = Type.Union([
  Type.Literal('when_to_go'),
  Type.Literal('visits_today'),
  Type.Literal('who_will_be_there'),
  Type.Literal('farm_now'),
]);

/**
 * The settings of a linked group chat (Google spec 6.6 and 8.7): the day thread of a Google Chat
 * space or a Telegram group, where the thread is a pinned head message the bot's replies quote.
 * Each one may be left out, which means its default.
 */
export const GroupChatSettingsInput = Type.Object(
  {
    dayThread: Type.Optional(
      Type.Union([Type.Literal('on'), Type.Literal('off')], {
        description:
          'Whether the group keeps a day thread (in Telegram, a pinned head message); `off` gets every notification as it comes. Default `on`.',
      }),
    ),
    openAt: Type.Optional(
      Type.Union(
        [
          Type.Literal('first_on_shift'),
          Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
        ],
        {
          description:
            'When the day thread opens: a time of day (`HH:MM`, in the farm’s time zone), or `first_on_shift` with the first person on shift. Default `07:00`.',
        },
      ),
    ),
    replies: Type.Optional(
      Type.Array(Reply, {
        uniqueItems: true,
        description:
          'What the bot replies in the thread. Default `time_to_go`, `danger` and `presence_trace`.',
      }),
    ),
    mentionOnDanger: Type.Optional(
      Type.Union([Type.Literal('on_shift'), Type.Literal('coming_today'), Type.Literal('nobody')], {
        description:
          'Whom a reply about danger mentions: the people on shift, everyone in "Who will be there" today, or nobody. Default `on_shift`.',
      }),
    ),
    headParts: Type.Optional(
      Type.Array(HeadPart, {
        uniqueItems: true,
        description: 'What the head message of the thread shows. Default all four.',
      }),
    ),
    locationId: Type.Optional(
      Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
        description: 'The location the group follows; null for the whole farm, the default.',
      }),
    ),
    shelves: Type.Optional(
      Type.Partial(Shelves, {
        description:
          'How the group gets each shelf of notifications (release spec 5.4): `ring` with a sound where the kind rings, `silent`, or `off`. A shelf left out takes its default: `now` rings, `visit` and `dispatcher` are off.',
      }),
    ),
    kinds: Type.Optional(Kinds),
    quiet: Type.Optional({
      ...GroupQuiet,
      description: 'The group’s quiet hours, their modes and reports. Default none.',
    }),
  },
  { additionalProperties: false },
);

/** The settings with every default filled. */
export const GroupChatSettings = Type.Object({
  dayThread: Type.Union([Type.Literal('on'), Type.Literal('off')]),
  openAt: Type.String(),
  replies: Type.Array(Reply),
  mentionOnDanger: Type.Union([
    Type.Literal('on_shift'),
    Type.Literal('coming_today'),
    Type.Literal('nobody'),
  ]),
  headParts: Type.Array(HeadPart),
  locationId: Type.Union([Type.String(), Type.Null()]),
  shelves: Shelves,
  kinds: Kinds,
  quiet: GroupQuiet,
});

export type GroupChatSettingsValue = Static<typeof GroupChatSettings>;

export const DEFAULT_GROUP_CHAT_SETTINGS: GroupChatSettingsValue = {
  dayThread: 'on',
  openAt: '07:00',
  replies: ['time_to_go', 'danger', 'presence_trace'],
  mentionOnDanger: 'on_shift',
  headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
  locationId: null,
  shelves: { ...GROUP_SHELVES },
  kinds: {},
  quiet: DEFAULT_GROUP_QUIET,
};

/** What is stored, with a default for whatever it leaves out. */
export function groupChatSettings(stored: Record<string, unknown>): GroupChatSettingsValue {
  const own = stored as Partial<GroupChatSettingsValue>;
  return {
    ...DEFAULT_GROUP_CHAT_SETTINGS,
    ...own,
    shelves: { ...GROUP_SHELVES, ...own.shelves },
    kinds: { ...own.kinds },
    quiet: {
      ...DEFAULT_GROUP_QUIET,
      ...own.quiet,
      modes: quietModesOf(own.quiet?.modes),
    },
  };
}
