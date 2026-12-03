import {
  type Button,
  type ButtonIcon,
  type ButtonRow,
  CLEAR_DATA,
  DETAILS_DATA,
  SHIFT_END_DATA,
} from '@plastic-barrel/channel-kit';
import type { Card, CardButton, ChatEvent, ChatMessage } from './chat-types.ts';
import { opensPresenceDialog } from './presence-data.ts';

/**
 * The function every button of the bot names. A click comes back as a `CARD_CLICKED` event with it
 * in `common.invokedFunction`; what the button does is in its `data` parameter, the same text as a
 * Telegram button's callback data, so both channels read a press the same way.
 */
export const ACTION_FUNCTION = 'pb';
/** The parameter that carries what a button does. */
const DATA = 'data';
/** The parameter of a dialog's button that names the message the dialog was opened from. */
const MESSAGE = 'message';

/**
 * Whether a button's data opens a dialog rather than acting at once: "Rejects…" does (under "print
 * finished" and under "say how many parts were rejected"), "Other time"
 * under the question until when does, and so do the presence buttons of a space that ask for a time.
 */
function opensDialog(data: string): boolean {
  return (
    CLEAR_DATA.exec(data)?.[1] === 'x' ||
    DETAILS_DATA.test(data) ||
    SHIFT_END_DATA.exec(data)?.[2] === 'o' ||
    opensPresenceDialog(data)
  );
}

/** The Material icon of each clearing button (clear-to-repair spec 6.4). */
export const BUTTON_MATERIAL_ICON: Readonly<Record<ButtonIcon, string>> = {
  cleared: 'check_circle',
  repeat: 'replay',
  rejects: 'delete',
  all_rejected: 'cancel',
  some_rejected: 'contrast',
  repair: 'construction',
  done: 'check',
  back: 'undo',
};

/** A card button for a button of the channel kit, with its Material icon when it has one. */
export function cardButton(button: Button, extra: Record<string, string> = {}): CardButton {
  const parameters = [
    { key: DATA, value: button.data },
    ...Object.entries(extra).map(([key, value]) => ({ key, value })),
  ];
  return {
    text: button.text,
    ...(button.icon === undefined
      ? {}
      : { icon: { materialIcon: { name: BUTTON_MATERIAL_ICON[button.icon] } } }),
    onClick: {
      action: {
        function: ACTION_FUNCTION,
        parameters,
        ...(opensDialog(button.data) ? { interaction: 'OPEN_DIALOG' as const } : {}),
      },
    },
  };
}

/**
 * A message with `text` and, when there are buttons, a card that holds them, one button list a
 * row. The text stays in `text`, so the phone's notification shows it; an empty card list takes the
 * card off when the message is edited.
 */
export function messageOf(text: string, rows: readonly ButtonRow[] = []): ChatMessage {
  const shown = rows.filter((row) => row.length > 0);
  return {
    text,
    cardsV2:
      shown.length === 0
        ? []
        : [
            {
              cardId: 'buttons',
              card: {
                sections: [
                  {
                    widgets: shown.map((row) => ({
                      buttonList: { buttons: row.map((button) => cardButton(button)) },
                    })),
                  },
                ],
              },
            },
          ],
  };
}

/** The fields an edit of a message the bot sent changes. */
export const EDIT_MASK = 'text,cardsV2';

/** What a pressed button does (its `data` parameter), or null when the event carries none. */
export function pressedData(event: ChatEvent): string | null {
  const fromCommon = event.common?.parameters?.[DATA];
  if (fromCommon !== undefined) return fromCommon;
  return event.action?.parameters?.find((parameter) => parameter.key === DATA)?.value ?? null;
}

/** The message a dialog's button names, or the one the clicked button was under. */
export function pressedMessage(event: ChatEvent): string | null {
  const named =
    event.common?.parameters?.[MESSAGE] ??
    event.action?.parameters?.find((parameter) => parameter.key === MESSAGE)?.value;
  return named ?? event.message?.name ?? null;
}

/** Every value the person chose in a dialog's input `name`, such as the ticked checkboxes. */
export function formValues(event: ChatEvent, name: string): string[] {
  return event.common?.formInputs?.[name]?.stringInputs?.value ?? [];
}

/** What the person entered in a dialog's input `name`, or null. */
export function formValue(event: ChatEvent, name: string): string | null {
  return event.common?.formInputs?.[name]?.stringInputs?.value?.[0] ?? null;
}

/** The synchronous answer that replaces the message the clicked button was under. */
export function updateMessage(message: ChatMessage): ChatMessage {
  return { ...message, actionResponse: { type: 'UPDATE_MESSAGE' } };
}

/** The synchronous answer that opens a dialog with `body`. */
export function openDialog(body: Card): ChatMessage {
  return { actionResponse: { type: 'DIALOG', dialogAction: { dialog: { body } } } };
}

/** The synchronous answer that closes the dialog, with a short note for the person. */
export function closeDialog(note: string, statusCode = 'OK'): ChatMessage {
  return {
    actionResponse: {
      type: 'DIALOG',
      dialogAction: { actionStatus: { statusCode, userFacingMessage: note } },
    },
  };
}

/** A button of a dialog: it sends `data` with the message the dialog was opened from. */
export function dialogButton(
  text: string,
  data: string,
  message: string | null,
  icon?: ButtonIcon,
): CardButton {
  return cardButton(
    { text, data, ...(icon === undefined ? {} : { icon }) },
    message === null ? {} : { [MESSAGE]: message },
  );
}
