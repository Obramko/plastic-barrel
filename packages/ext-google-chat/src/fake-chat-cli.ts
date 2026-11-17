/**
 * A fake Google Chat for running the bot locally: `pnpm dev:fake-chat`. It serves the Chat API and
 * Google's signing certificates on `FAKE_CHAT_PORT` (18091), and turns each line typed into an event
 * signed as Google signs them, sent to the bot as one person's direct message:
 *
 * - any text is a message, such as `/status` or `hello`;
 * - `click <data>` presses the newest button that carries `<data>`, such as `click q:60`.
 *
 * It prints the bot's answer and every message the bot posts or edits through the API. See "Running
 * the Google Chat bot locally" in CONTRIBUTING.md.
 */
import { createInterface } from 'node:readline';
import { systemClock } from '@plastic-barrel/core';
import type { ChatEvent, ChatMessage } from './chat-types.ts';
import { FakeChat } from './fake-chat.ts';

const port = Number(process.env.FAKE_CHAT_PORT ?? '18091');
const publicUrl = (process.env.PB_PUBLIC_URL ?? 'http://127.0.0.1:18080').replace(/\/+$/, '');
const botUrl = process.env.BOT_URL ?? 'http://127.0.0.1:8090/ext/google-chat/events';
const audience = `${publicUrl}/ext/google-chat/events`;
const space = { name: 'spaces/AAAAlocal', spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true };
const user = { name: 'users/1000', displayName: 'Whiskers', type: 'HUMAN' };

const chat = await FakeChat.start(port);
console.log(`Fake Chat API on ${chat.url}; events go to ${botUrl} for ${audience}.`);
console.log('Type a message, or "click <data>" to press a button. Ctrl+D stops.');

/** The buttons of a message as `text [data]`. */
function buttonsOf(message: ChatMessage): string[] {
  return (message.cardsV2 ?? []).flatMap((card) =>
    card.card.sections.flatMap((section) =>
      section.widgets.flatMap((widget) =>
        'buttonList' in widget
          ? widget.buttonList.buttons.map((button) => {
              const action = 'action' in button.onClick ? button.onClick.action : null;
              const data = action?.parameters?.find((parameter) => parameter.key === 'data');
              return `${button.text} [${data?.value ?? 'link'}]`;
            })
          : [],
      ),
    ),
  );
}

function show(label: string, message: ChatMessage): void {
  console.log(`${label}: ${message.text ?? ''}`);
  for (const button of buttonsOf(message)) console.log(`  ${button}`);
}

/** What the fake has shown so far, so a change prints once. */
const seen = new Map<string, string>();
function printChanges(): void {
  for (const message of chat.messages.values()) {
    const now = JSON.stringify(message);
    if (seen.get(message.name) === now) continue;
    show(seen.has(message.name) ? `edited ${message.name}` : `posted ${message.name}`, message);
    seen.set(message.name, now);
  }
}
setInterval(printChanges, 500).unref();

async function send(event: ChatEvent): Promise<void> {
  const response = await fetch(botUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${chat.signToken(audience, systemClock.now())}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(event),
  });
  const answer = (await response.json()) as ChatMessage;
  if (!response.ok) console.log(`the bot answered ${response.status}`);
  else if (answer.actionResponse !== undefined || answer.text !== undefined) {
    show(`answer (${answer.actionResponse?.type ?? 'NEW_MESSAGE'})`, answer);
  }
}

const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const typed = line.trim();
  if (typed === '') continue;
  const base = {
    eventTime: systemClock.now().toISOString(),
    user,
    space,
    common: { userLocale: 'en' },
  };
  try {
    if (typed.startsWith('click ')) {
      const data = typed.slice(6).trim();
      const message = [...chat.messages.values()]
        .reverse()
        .find((candidate) => buttonsOf(candidate).some((button) => button.endsWith(`[${data}]`)));
      await send({
        ...base,
        type: 'CARD_CLICKED',
        ...(message === undefined
          ? {}
          : { message: { ...message, sender: { ...user, type: 'BOT' } } }),
        action: { actionMethodName: 'pb', parameters: [{ key: 'data', value: data }] },
        common: { userLocale: 'en', invokedFunction: 'pb', parameters: { data } },
      });
    } else {
      await send({ ...base, type: 'MESSAGE', message: { text: typed, argumentText: typed } });
    }
  } catch (error) {
    console.log(
      `could not reach the bot: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
await chat.stop();
