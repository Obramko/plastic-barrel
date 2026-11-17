import type { VisitAnnouncerOptions } from '@plastic-barrel/channel-kit';
import type { Bot } from 'grammy';
import { cannotEdit } from './reminders.ts';

/** `send` and `edit` through a grammY bot, and which refusals say a message cannot be edited again. */
export function plainOutbox(
  api: Bot['api'],
): Pick<VisitAnnouncerOptions, 'send' | 'edit' | 'cannotEdit'> {
  return {
    send: async (address, message) => (await api.sendMessage(address, message)).message_id,
    edit: (address, messageId, message) => api.editMessageText(address, messageId, message),
    cannotEdit,
  };
}
