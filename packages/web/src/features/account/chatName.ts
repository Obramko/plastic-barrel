import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';

/** What the account page and the connect page call a chat of any channel. */
export function chatName(
  i18n: I18n,
  chat: { channel: string; chatKind: 'private' | 'group'; title: string | null; address?: string },
): string {
  const title = chat.title;
  const address = chat.address ?? '';
  if (chat.channel === 'google-chat') {
    if (chat.chatKind === 'private') return i18n._(msg`Google Chat: direct message`);
    return title === null
      ? i18n._(msg`Google Chat space`)
      : i18n._(msg`Google Chat space “${title}”`);
  }
  if (chat.channel === 'telegram') {
    if (title !== null) return i18n._(msg`Telegram chat “${title}”`);
    return address === '' ? i18n._(msg`Telegram chat`) : i18n._(msg`Telegram chat ${address}`);
  }
  return `${chat.channel} ${title ?? address}`.trim();
}
