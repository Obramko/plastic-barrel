import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { confirmButtonData } from './start-confirmation.ts';

const MITTENS = '11111111-1111-4111-8111-111111111111';
const LUNA = '22222222-2222-4222-8222-222222222222';
const WEB = 'https://farm.example.cat';

/** Private chats are their people's Telegram ids, so a press in the group names its sender. */
const WHISKERS = 901;
const SOCKS = 902;
const NALA = 903;
const GROUP = -905;

const ALL = ['printers.view', 'printers.operate', 'filaments.map'];
const LINKS = [
  { address: String(WHISKERS), username: 'whiskers', permissions: ALL, chatKind: 'private' },
  {
    address: String(SOCKS),
    username: 'socks',
    permissions: ['printers.view', 'printers.operate'],
    chatKind: 'private',
  },
  { address: String(NALA), username: 'nala', permissions: ['printers.view'], chatKind: 'private' },
  { address: String(GROUP), username: 'whiskers', permissions: ALL, chatKind: 'group' },
].map((link) => ({
  ...link,
  // A private chat records whose it is: its person's Telegram user id, here the chat's own.
  actor: link.chatKind === 'private' ? link.address : null,
  userId: `user-${link.username}`,
  locale: 'uk',
  language: 'uk',
  timeZone: 'UTC',
  groupS: 0,
  closedMessages: 'leave',
}));

function start(printerId: string, plate: string, reasons: string[], extra: object = {}) {
  return {
    printerId,
    kind: 'start',
    outcome: 'waiting',
    outcomeReason: null,
    sentence: '',
    passedOver: [],
    nothing: null,
    start: {
      plateId: `${plate}-id`,
      plateName: plate,
      heatAt: '2026-11-14T08:10:00.000Z',
      awaitsConfirmation: reasons,
      confirmation: null,
      unmappedSlots: [],
      loadedSpool: null,
      ...extra,
    },
  };
}

/** The farm as the bot reads it, and what the bot asked of it. */
const farm = {
  decisions: [] as object[],
  confirmations: [] as Array<{
    address: string;
    actor?: string;
    printerId: string;
    save: boolean;
    waitId?: string;
  }>,
  refuse: null as { status: number; code: string } | null,
  linked: [] as object[],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A plastic-barrel API with just what the confirmation reads and does. */
async function fakeApi(input: Request | string | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : new Request(input, init);
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === '/api/channel-links') return json(LINKS);
  if (pathname === '/api/settings') return json({ farm: { notificationGroupS: 0 } });
  if (pathname === '/api/printers') {
    return json([
      { id: MITTENS, name: 'Mittens' },
      { id: LUNA, name: 'Luna' },
    ]);
  }
  if (pathname === '/api/scheduler/decisions') {
    return json({ mode: 'on', at: null, decisions: farm.decisions });
  }
  const confirm =
    /^\/api\/channel-links\/telegram\/([^/]+)\/printers\/([^/]+)\/start-confirmation$/;
  const match = confirm.exec(pathname);
  if (match !== null && request.method === 'POST') {
    const body = (await request.json()) as { saveCompatibility?: boolean; waitId?: string };
    if (farm.refuse !== null) {
      return json({ error: 'refused', code: farm.refuse.code }, farm.refuse.status);
    }
    const actor = searchParams.get('actor');
    farm.confirmations.push({
      address: match[1] as string,
      ...(actor === null ? {} : { actor }),
      printerId: match[2] as string,
      save: body.saveCompatibility === true,
      ...(body.waitId === undefined ? {} : { waitId: body.waitId }),
    });
    return json({ decision: null, linked: farm.linked });
  }
  return json({ error: 'Not found', code: 'not_found' }, 404);
}

let telegram: FakeTelegram;
let bot: Bot;

const sentTo = (chatId: number) => telegram.sent.filter((message) => message.chatId === chatId);

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Sends a command and answers the bot's reply to it. */
async function say(chatId: number, text: string, chatType: 'private' | 'group' = 'private') {
  const before = sentTo(chatId).length;
  telegram.say(chatId, text, 'uk', chatType);
  await waitFor(() => sentTo(chatId).length > before, `a reply to ${text}`);
  return sentTo(chatId).at(-1) as (typeof telegram.sent)[number];
}

/** Presses a button under the last message of a chat and answers the bot's answer. */
async function press(
  chatId: number,
  data: string,
  options: { chatType?: 'private' | 'group'; fromId?: number } = {},
): Promise<string | null> {
  const message = sentTo(chatId).at(-1);
  const id = telegram.press(chatId, message?.messageId ?? 1, data, { ...options, text: 'x' });
  await waitFor(() => telegram.handled(id), `the bot to handle ${data}`);
  return telegram.answers.find((answer) => answer.id === id)?.text ?? null;
}

const labels = (message: { rows: Array<Array<{ text: string }>> }) =>
  message.rows.flat().map((button) => button.text);

beforeAll(async () => {
  telegram = await FakeTelegram.start();
  const client = createPlasticBarrelClient('http://farm.test', { fetch: fakeApi });
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 0),
    webUrl: WEB,
    clock: { now: () => new Date('2026-11-14T07:00:00Z') },
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
});

beforeEach(() => {
  farm.decisions = [
    start(MITTENS, 'Wand handles x4', ['filament_unmapped'], {
      unmappedSlots: [{ slot: 0, filamentProfileId: 'pla', filamentProfileName: 'Cat PLA Black' }],
      // A Spoolman spool carries only the colour code; its filament's named colour gives the words.
      loadedSpool: {
        spoolId: '7',
        filamentId: '11',
        material: 'PLA',
        colour: '1a1a1a',
        colourName: 'чорний',
        label: 'Cat PLA Black · Whisker Works · №7',
      },
    }),
    start(LUNA, 'Laser mice x8', ['block', 'pause_change']),
  ];
  farm.confirmations = [];
  farm.refuse = null;
  farm.linked = [];
});

describe('start confirmation in the bot', () => {
  it('lists the starts that wait, why, and a link to each printer’s page', async () => {
    const message = await say(WHISKERS, '/confirm');
    expect(message.text).toContain('Чекають підтвердження старту');
    expect(message.text).toContain('Mittens: Wand handles x4, нагрів о 08:10');
    expect(message.text).toContain(
      'плиту нарізано з профілем філаменту «Cat PLA Black», а ферма не знає, які філаменти до нього підходять; на принтері Cat PLA Black · Whisker Works · №7, перевірте, чи підходить',
    );
    expect(message.text).not.toContain('1a1a1a');
    expect(message.text).toContain(`${WEB}/printers/${MITTENS}`);
    expect(message.text).toContain('Luna: Laser mice x8');
    expect(message.text).toContain('після блокування друку');
    expect(message.text).toContain('плита міняє філамент на паузі, хтось має бути поруч');
    expect(message.text).not.toContain('тіньовому режимі');
    expect(labels(message)).toEqual([
      'Luna: Підтвердити старт',
      'Mittens: Лише цього разу',
      'Mittens: Зберегти сумісність',
    ]);
  });

  it('names a spool whose colour has no name by its material alone, never by the code', async () => {
    farm.decisions = [
      start(MITTENS, 'Wand handles x4', ['filament_unmapped'], {
        unmappedSlots: [
          { slot: 0, filamentProfileId: 'pla', filamentProfileName: 'Cat PLA Black' },
        ],
        loadedSpool: {
          spoolId: '7',
          filamentId: '11',
          material: 'PLA',
          colour: '1a1a1a',
          colourName: null,
          label: 'PLA · №7',
        },
      }),
    ];
    const message = await say(WHISKERS, '/confirm');
    expect(message.text).toContain('на принтері PLA · №7');
    expect(message.text).not.toContain('1a1a1a');
  });

  it('says what each head of a plate for two holds', async () => {
    farm.decisions = [
      start(MITTENS, 'Two-colour mice x4', ['filament_unmapped'], {
        unmappedSlots: [
          { slot: 1, tool: 1, filamentProfileId: 'petg', filamentProfileName: 'Tabby PETG' },
        ],
        loadedTools: [
          { tool: 0, spool: null, untracked: 'Cat PLA, рожевий' },
          {
            tool: 1,
            spool: {
              spoolId: '8',
              filamentId: '12',
              material: 'PETG',
              colour: '808080',
              colourName: 'сірий',
              label: 'Tabby PETG Grey · №8',
            },
            untracked: null,
          },
        ],
      }),
    ];
    expect((await say(WHISKERS, '/confirm')).text).toContain(
      'на принтері T0: Cat PLA, рожевий; T1: Tabby PETG Grey · №8',
    );
  });

  describe('with the links of the closest earlier profile', () => {
    const suggestion = (filaments: Array<{ id: string; name: string }>) => ({
      from: { id: 'september', name: 'Cat PLA Black 18 September' },
      filamentIds: filaments.map((one) => one.id),
      filaments,
    });
    const propose = (filaments: Array<{ id: string; name: string }>) => {
      const [waiting] = farm.decisions as [{ start: { unmappedSlots: Array<object> } }];
      waiting.start.unmappedSlots = [
        {
          slot: 0,
          tool: null,
          filamentProfileId: 'pla',
          filamentProfileName: 'Cat PLA Black',
          suggestion: suggestion(filaments),
        },
      ];
    };
    const black = { id: '11', name: 'Tabby Black' };
    const orange = { id: '12', name: 'Tabby Orange' };
    const pink = { id: '13', name: 'Tabby Pink' };

    it('says what the button links when the loaded filament is among them', async () => {
      propose([black, orange]);
      expect((await say(WHISKERS, '/confirm')).text).toContain(
        '  · «Зберегти сумісність» пов’яже Tabby Black і Tabby Orange, як у профілі «Cat PLA Black 18 September»',
      );
    });

    it('warns when it is not, and says that the button links it alone', async () => {
      propose([orange, pink]);
      const { text } = await say(WHISKERS, '/confirm');
      expect(text).toContain(
        '  · увага: найближчий попередній профіль «Cat PLA Black 18 September» друкує Tabby Orange і Tabby Pink, заправленої котушки серед них немає',
      );
      expect(text).toContain('  · «Зберегти сумісність» пов’яже лише заправлений філамент');
    });

    it('warns someone who may not link, and says nothing of the button', async () => {
      propose([orange, pink]);
      const { text } = await say(SOCKS, '/confirm');
      expect(text).toContain('увага: найближчий попередній профіль');
      expect(text).not.toContain('Зберегти сумісність');
      propose([black, orange]);
      expect((await say(SOCKS, '/confirm')).text).not.toContain('пов’яже');
    });

    it('names what was linked, or says that it was saved when the names are too long', async () => {
      farm.linked = [{ filamentName: 'Tabby Black' }, { filamentName: 'Tabby Orange' }];
      expect(await press(WHISKERS, confirmButtonData(MITTENS, true))).toBe(
        'Старт підтверджено, пов’язано: Tabby Black і Tabby Orange.',
      );
      farm.linked = Array.from({ length: 20 }, (_, i) => ({ filamentName: `Tabby Shade ${i}` }));
      expect(await press(WHISKERS, confirmButtonData(MITTENS, true))).toBe(
        'Старт підтверджено, сумісність збережено.',
      );
    });
  });

  describe('of a filament that is not linked to the profile', () => {
    const notLinked = (filamentId: string | null, extra: object = {}, whole: object = {}) => {
      farm.decisions = [
        start(MITTENS, 'Wand handles x4', ['filament_not_linked'], {
          notLinkedSlots: [
            {
              slot: 0,
              tool: null,
              filamentProfileId: 'petg',
              filamentProfileName: 'Tabby PETG 18 September',
              filamentId,
              filamentName: filamentId === null ? null : 'Tabby White',
              ...extra,
            },
          ],
          ...whole,
        }),
      ];
    };

    it('names it, says what saving links, and gives both buttons', async () => {
      notLinked('4');
      const message = await say(WHISKERS, '/confirm');
      expect(message.text).toContain(
        'заправлений філамент Tabby White не пов’язаний із профілем «Tabby PETG 18 September»',
      );
      expect(message.text).toContain('«Зберегти сумісність» пов’яже лише заправлений філамент');
      expect(labels(message)).toEqual(['Mittens: Лише цього разу', 'Mittens: Зберегти сумісність']);
    });

    it('its buttons confirm the start the message showed, and say when it changed since', async () => {
      notLinked('4', {}, { waitId: '0a1b2c3d' });
      const message = await say(WHISKERS, '/confirm');
      const [once, save] = message.rows.flat().map((button) => button.data ?? '');
      expect(Buffer.byteLength(save ?? '')).toBeLessThanOrEqual(64);
      await press(WHISKERS, once ?? '');
      await press(WHISKERS, save ?? '');
      expect(farm.confirmations).toMatchObject([
        { printerId: MITTENS, save: false, waitId: '0a1b2c3d' },
        { printerId: MITTENS, save: true, waitId: '0a1b2c3d' },
      ]);
      farm.refuse = { status: 409, code: 'start_changed' };
      expect(await press(WHISKERS, save ?? '')).toBe(
        'Котушка або плита вже інша, нічого не запущено. Надішліть /confirm ще раз.',
      );
    });

    it('offers no link to a user without filaments.map', async () => {
      notLinked('4');
      const message = await say(SOCKS, '/confirm');
      expect(message.text).toContain('Tabby White');
      expect(message.text).not.toContain('Зберегти сумісність');
      expect(labels(message)).toEqual(['Mittens: Лише цього разу']);
    });

    it('of a printer without tracking names its list, and only confirms', async () => {
      notLinked(null);
      const message = await say(WHISKERS, '/confirm');
      expect(message.text).toContain(
        'профілю «Tabby PETG 18 September» немає у списку філаментів принтера; додайте його туди, щоб такі плити стартували без питань',
      );
      expect(labels(message)).toEqual(['Mittens: Підтвердити старт']);
      notLinked(null, { tool: 1 });
      expect((await say(WHISKERS, '/confirm')).text).toContain('немає у списку філаментів T1;');
    });
  });

  it('shows only the buttons the chat user may press', async () => {
    expect(labels(await say(SOCKS, '/confirm'))).toEqual([
      'Luna: Підтвердити старт',
      'Mittens: Лише цього разу',
    ]);
    const viewer = await say(NALA, '/confirm');
    expect(viewer.text).toContain('Mittens');
    expect(labels(viewer)).toEqual([]);
  });

  it('the button confirms with the chat user’s permissions and takes that printer’s buttons off', async () => {
    await say(SOCKS, '/confirm');
    expect(await press(SOCKS, confirmButtonData(MITTENS, false))).toBe('Старт підтверджено.');
    expect(farm.confirmations).toEqual([
      { address: String(SOCKS), printerId: MITTENS, save: false },
    ]);
    const edit = telegram.edits.filter((entry) => entry.chatId === SOCKS).at(-1);
    expect(edit?.rows.flat().map((button) => button.text)).toEqual(['Luna: Підтвердити старт']);
  });

  it('saves the compatibility only for a user with filaments.map', async () => {
    await say(SOCKS, '/confirm');
    expect(await press(SOCKS, confirmButtonData(MITTENS, true))).toBe(
      'Ваш акаунт не має права пов’язувати філаменти.',
    );
    expect(farm.confirmations).toEqual([]);
    await say(WHISKERS, '/confirm');
    expect(await press(WHISKERS, confirmButtonData(MITTENS, true))).toBe(
      'Старт підтверджено, сумісність збережено.',
    );
    expect(farm.confirmations).toEqual([
      { address: String(WHISKERS), printerId: MITTENS, save: true },
    ]);
  });

  it('a viewer’s press confirms nothing', async () => {
    await say(NALA, '/confirm');
    expect(await press(NALA, confirmButtonData(LUNA, false))).toBe(
      'Ваш акаунт не має права підтверджувати старт.',
    );
    expect(farm.confirmations).toEqual([]);
  });

  it('a press in a group acts for the person who pressed', async () => {
    await say(GROUP, '/confirm', 'group');
    expect(
      await press(GROUP, confirmButtonData(LUNA, false), { chatType: 'group', fromId: SOCKS }),
    ).toBe('Старт підтверджено.');
    // The group and the presser's Telegram id, not the presser's private chat (Google spec 6.3).
    expect(farm.confirmations).toEqual([
      { address: String(GROUP), actor: String(SOCKS), printerId: LUNA, save: false },
    ]);
  });

  it('/confirm with a printer’s name confirms it for this print only', async () => {
    expect((await say(WHISKERS, '/confirm mittens')).text).toBe('Mittens: старт підтверджено.');
    expect(farm.confirmations).toEqual([
      { address: String(WHISKERS), printerId: MITTENS, save: false },
    ]);
    expect((await say(WHISKERS, '/confirm Tiger')).text).toBe(
      'Принтера «Tiger» немає. Принтери: Luna, Mittens.',
    );
  });

  it('says so when nothing waits, or the start was confirmed meanwhile', async () => {
    farm.refuse = { status: 409, code: 'nothing_to_confirm' };
    expect((await say(WHISKERS, '/confirm Luna')).text).toBe(
      'Luna: ніщо не чекає підтвердження старту.',
    );
    farm.decisions = [];
    expect((await say(WHISKERS, '/confirm')).text).toBe('Жоден старт не чекає підтвердження.');
  });
});
