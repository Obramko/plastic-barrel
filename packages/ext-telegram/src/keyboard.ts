import type { Button, ButtonIcon } from '@plastic-barrel/channel-kit';

/**
 * Telegram draws only text on an inline button, so a clearing button's icon is an emoji at the start
 * of its label (clear-to-repair spec 6.4).
 */
export const BUTTON_EMOJI: Readonly<Record<ButtonIcon, string>> = {
  cleared: '✅',
  repeat: '🔁',
  rejects: '🗑',
  all_rejected: '❌',
  some_rejected: '◐',
  repair: '🔧',
  done: '✅',
  back: '↩',
};

/** An inline keyboard button for a button of the channel kit, its emoji in front of the text. */
export function inlineButton(button: Button): { text: string; callback_data: string } {
  return {
    text: button.icon === undefined ? button.text : `${BUTTON_EMOJI[button.icon]} ${button.text}`,
    callback_data: button.data,
  };
}
