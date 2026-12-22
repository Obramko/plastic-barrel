import type { Language } from '@plastic-barrel/channel-kit';
import type { Api } from 'grammy';

/** One entry of the menu Telegram shows next to the message field and when someone types "/". */
export interface MenuCommand {
  command: string;
  description: string;
}

const DESCRIPTIONS: Record<Language, Record<string, string>> = {
  en: {
    ask: 'Ask in your own words: /ask what is free now?',
    status: 'Printer states',
    leaving: 'I am leaving the farm: /leaving or /leaving 18:00',
    break: 'I take a break until a time: /break 14:00',
    staying: 'I stay until a time: /staying 23:00',
    coming: 'I come at a time: /coming tomorrow 10:00-20:00',
    dropby: 'I drop by: /dropby 20:00 or /dropby 20:00-20:45',
    skip: 'I skip part of a day: /skip tomorrow morning',
    confirm: 'Starts that wait for a confirmation: /confirm or /confirm Mittens',
    quiet: 'Do not disturb for a while, or see your quiet hours',
    password: 'I forgot my password: get a link for a new one',
    link: 'Link this chat: /link CODE',
    unlink: 'Stop the messages in this chat',
    help: 'What this bot does',
  },
  uk: {
    ask: 'Спитати своїми словами: /ask що зараз вільне?',
    status: 'Стан принтерів',
    leaving: 'Я йду з ферми: /leaving або /leaving 18:00',
    break: 'У мене перерва до певного часу: /break 14:00',
    staying: 'Я лишаюся до певного часу: /staying 23:00',
    coming: 'Я прийду: /coming tomorrow 10:00-20:00',
    dropby: 'Я загляну: /dropby 20:00 або /dropby 20:00-20:45',
    skip: 'Мене не буде частину дня: /skip tomorrow morning',
    confirm: 'Старти, що чекають підтвердження: /confirm або /confirm Mittens',
    quiet: 'Не турбувати якийсь час або переглянути тихі години',
    password: 'Не пам’ятаю пароля: отримати посилання для нового',
    link: 'Прив’язати цей чат: /link КОД',
    unlink: 'Більше не надсилати сюди повідомлень',
    help: 'Що вміє цей бот',
  },
};

/** The presence commands answer only in a private chat (scheduler spec 4.2), so a group lists none. */
const COMMANDS = {
  private: [
    'status',
    'ask',
    'leaving',
    'break',
    'staying',
    'coming',
    'dropby',
    'skip',
    'confirm',
    'quiet',
    'password',
    'link',
    'unlink',
    'help',
  ],
  group: ['status', 'ask', 'confirm', 'link', 'unlink', 'help'],
} as const;

/** The commands a chat of this kind can use, described in the language. */
export function commandMenu(language: Language, chat: 'private' | 'group'): MenuCommand[] {
  return COMMANDS[chat].map((command) => ({
    command,
    description: DESCRIPTIONS[language][command] ?? command,
  }));
}

/** What a chat's own menu depends on. */
export interface MenuChat {
  address: string;
  chatKind: 'private' | 'group';
  language: Language;
}

/** The chat's own menu, in the language of its link rather than of the reader's app. */
export function setChatMenu(api: Pick<Api, 'setMyCommands'>, chat: MenuChat): Promise<true> {
  return api.setMyCommands(commandMenu(chat.language, chat.chatKind), {
    scope: { type: 'chat', chat_id: Number(chat.address) },
  });
}

/** Removes the chat's own menu, so it falls back to the menu of its kind of chat. */
export function removeChatMenu(api: Pick<Api, 'deleteMyCommands'>, address: string): Promise<true> {
  return api.deleteMyCommands({ scope: { type: 'chat', chat_id: Number(address) } });
}

/** Gives every linked chat its own menu; a chat that fails is logged and the rest go on. */
export async function setChatMenus(
  api: Pick<Api, 'setMyCommands'>,
  chats: readonly MenuChat[],
  options: { log: (message: string, error?: unknown) => void },
): Promise<void> {
  for (const chat of chats) {
    try {
      await setChatMenu(api, chat);
    } catch (error) {
      options.log('could not set the command menu of a chat', error);
    }
  }
}

/**
 * Sets the command menu of private chats and of groups: English for every app, Ukrainian for apps in
 * Ukrainian. A refusal is logged and the bot goes on without a menu.
 */
export async function setCommandMenus(
  api: Pick<Api, 'setMyCommands'>,
  options: { log: (message: string, error?: unknown) => void },
): Promise<void> {
  try {
    for (const chat of ['private', 'group'] as const) {
      const scope = { type: chat === 'private' ? 'all_private_chats' : 'all_group_chats' } as const;
      await api.setMyCommands(commandMenu('en', chat), { scope });
      await api.setMyCommands(commandMenu('uk', chat), { scope, language_code: 'uk' });
    }
  } catch (error) {
    options.log('could not set the command menu', error);
  }
}
