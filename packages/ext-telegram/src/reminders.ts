import type { ButtonRow, VisitMessagesOptions } from '@plastic-barrel/channel-kit';
import { type Bot, GrammyError } from 'grammy';

/**
 * `send`, `edit` and `remove` of the visit messages through a grammY bot, with the buttons as an
 * inline keyboard. A message that need not ring goes out with `disable_notification`; one that
 * rings leaves quiet hours to decide (`QuietSends`).
 */
export function visitOutbox(
  api: Bot['api'],
): Pick<VisitMessagesOptions, 'send' | 'edit' | 'remove' | 'cannotEdit'> {
  const markup = (rows: ButtonRow[]) => ({
    reply_markup: {
      inline_keyboard: rows.map((row) =>
        row.map((button) => ({ text: button.text, callback_data: button.data })),
      ),
    },
  });
  return {
    send: async (address, message, rows, ring) =>
      (
        await api.sendMessage(address, message, {
          ...markup(rows),
          ...(ring ? {} : { disable_notification: true }),
        })
      ).message_id,
    edit: async (address, messageId, message, rows) => {
      try {
        await api.editMessageText(address, messageId, message, markup(rows));
      } catch (error) {
        // After a restart the bot does not know what a kept message shows, so an edit may repeat
        // it; the message already says the right thing.
        if (!notModified(error)) throw error;
      }
    },
    remove: (address, messageId) => api.deleteMessage(address, messageId),
    cannotEdit,
  };
}

/** The Bot API's answer when an edit would change nothing. */
const NOT_MODIFIED = /message is not modified/i;

export function notModified(error: unknown): boolean {
  return (
    error instanceof GrammyError && error.error_code === 400 && NOT_MODIFIED.test(error.description)
  );
}

/** Bot API refusals that say a message will never be editable again. */
const NOT_EDITABLE =
  /message to edit not found|message can't be edited|message to delete not found|message can't be deleted|message_id_invalid/i;

export function cannotEdit(error: unknown): boolean {
  return (
    error instanceof GrammyError && error.error_code === 400 && NOT_EDITABLE.test(error.description)
  );
}
