import {
  ChannelRecord as ChannelKitRecord,
  type ChannelRecordOptions,
  pressAction,
} from '@plastic-barrel/channel-kit';
import type { Context, MiddlewareFn, Transformer } from 'grammy';

/** The record of sent messages for Telegram chats; a message is known by its Telegram message id. */
export class ChannelRecord extends ChannelKitRecord {
  constructor(options: Omit<ChannelRecordOptions, 'channel'>) {
    super({ ...options, channel: 'telegram' });
  }
}

/**
 * Records every button press, and every message the bot sends, edits or deletes through the
 * update's own context: answers to commands are `reply`, and an edit of a message the record knows
 * is its edit. Messages sent through `bot.api` (the notifier, the reminders) report themselves.
 */
export function recording(record: ChannelKitRecord): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (query?.data !== undefined && ctx.chat !== undefined) {
      record.pressed({
        address: String(ctx.chat.id),
        actor: String(query.from.id),
        messageId: query.message?.message_id ?? null,
        action: pressAction(query.data),
      });
    }
    ctx.api.config.use(replies(record));
    await next();
  };
}

function replies(record: ChannelKitRecord): Transformer {
  return async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    if (!result.ok) return result;
    const sent = payload as { chat_id?: number | string; message_id?: number };
    const address = sent.chat_id === undefined ? null : String(sent.chat_id);
    if (address === null) return result;
    if (method === 'sendMessage') {
      const messageId = (result.result as { message_id: number }).message_id;
      const silent = (payload as { disable_notification?: boolean }).disable_notification === true;
      record.sent(address, messageId, { shelf: 'reply', rang: !silent });
    } else if (
      (method === 'editMessageText' || method === 'editMessageReplyMarkup') &&
      sent.message_id !== undefined
    ) {
      record.edited(address, sent.message_id);
    } else if (method === 'deleteMessage' && sent.message_id !== undefined) {
      record.removed(address, sent.message_id);
    }
    return result;
  };
}
