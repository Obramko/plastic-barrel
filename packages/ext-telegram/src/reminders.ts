import type { ReminderButton, VisitRemindersOptions } from '@plastic-barrel/channel-kit';
import { type Bot, GrammyError } from 'grammy';

/**
 * `send` and `edit` through a grammY bot, with the buttons as an inline keyboard, and which Bot API
 * refusals say a message cannot be edited again.
 */
export function botOutbox(
  api: Bot['api'],
): Pick<VisitRemindersOptions, 'send' | 'edit' | 'cannotEdit'> {
  const markup = (buttons: ReminderButton[]) => ({
    reply_markup: {
      inline_keyboard: buttons.map((button) => [{ text: button.text, callback_data: button.data }]),
    },
  });
  return {
    send: async (address, message, buttons) =>
      (await api.sendMessage(address, message, markup(buttons))).message_id,
    edit: (address, messageId, message, buttons) =>
      api.editMessageText(address, messageId, message, markup(buttons)),
    cannotEdit,
  };
}

/** Bot API refusals that say a message will never be editable again. */
const NOT_EDITABLE = /message to edit not found|message can't be edited|message_id_invalid/i;

export function cannotEdit(error: unknown): boolean {
  return (
    error instanceof GrammyError && error.error_code === 400 && NOT_EDITABLE.test(error.description)
  );
}
