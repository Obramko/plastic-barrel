import Type, { type Static } from 'typebox';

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
});

export type GroupChatSettingsValue = Static<typeof GroupChatSettings>;

export const DEFAULT_GROUP_CHAT_SETTINGS: GroupChatSettingsValue = {
  dayThread: 'on',
  openAt: '07:00',
  replies: ['time_to_go', 'danger', 'presence_trace'],
  mentionOnDanger: 'on_shift',
  headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
  locationId: null,
};

/** What is stored, with a default for whatever it leaves out. */
export function groupChatSettings(stored: Record<string, unknown>): GroupChatSettingsValue {
  return { ...DEFAULT_GROUP_CHAT_SETTINGS, ...(stored as Partial<GroupChatSettingsValue>) };
}
