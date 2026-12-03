/**
 * The parts of Google Chat's JSON this extension reads and writes, as Google's reference describes
 * them (developers.google.com/workspace/chat/api/reference/rest/v1). Everything else is ignored.
 */

/** A person or an app in Chat: `name` is `users/{id}`. */
export interface ChatUser {
  name: string;
  displayName?: string;
  type?: 'HUMAN' | 'BOT' | string;
}

/**
 * A space: `name` is `spaces/{id}`. A direct message has `spaceType` `DIRECT_MESSAGE` (the
 * deprecated `type` says `DM`); `singleUserBotDm` marks one between the app and one person.
 */
export interface ChatSpace {
  name: string;
  spaceType?: 'SPACE' | 'GROUP_CHAT' | 'DIRECT_MESSAGE' | string;
  type?: 'ROOM' | 'DM' | string;
  singleUserBotDm?: boolean;
  displayName?: string;
}

/** A key and a value a button sends back when it is clicked. */
export interface ActionParameter {
  key: string;
  value: string;
}

/**
 * What a click on a button does: open a link, or send the app a `CARD_CLICKED` event naming
 * `function` with `parameters`. `interaction` `OPEN_DIALOG` makes that event a dialog request.
 */
export interface CardButton {
  text: string;
  /** A Material icon in front of the text (Google Material Symbols, by name). */
  icon?: { materialIcon: { name: string } };
  disabled?: boolean;
  onClick:
    | { openLink: { url: string } }
    | {
        action: {
          function: string;
          parameters?: ActionParameter[];
          interaction?: 'OPEN_DIALOG';
        };
      };
}

/** A widget of a card section; only the kinds this extension draws. */
export type CardWidget =
  | { textParagraph: { text: string } }
  | { buttonList: { buttons: CardButton[] } }
  | {
      textInput: {
        name: string;
        label: string;
        type?: 'SINGLE_LINE' | 'MULTIPLE_LINE';
        value?: string;
        hintText?: string;
      };
    }
  | {
      selectionInput: {
        name: string;
        label: string;
        type: 'DROPDOWN' | 'RADIO_BUTTON' | 'CHECK_BOX' | 'SWITCH';
        items: Array<{ text: string; value: string; selected?: boolean }>;
      };
    };

/** The body of a card or a dialog: an optional header and sections of widgets. */
export interface Card {
  header?: { title: string; subtitle?: string };
  sections: Array<{ header?: string; widgets: CardWidget[] }>;
}

/** A card of a message (`cardsV2[]`). */
export interface CardWithId {
  cardId: string;
  card: Card;
}

/** How the answer to an event is posted (`Message.actionResponse`). */
export interface ActionResponse {
  type:
    | 'NEW_MESSAGE'
    | 'UPDATE_MESSAGE'
    | 'UPDATE_USER_MESSAGE_CARDS'
    | 'REQUEST_CONFIG'
    | 'DIALOG'
    | 'UPDATE_WIDGET';
  url?: string;
  /** With `DIALOG`: the dialog to show, or the status that closes the one open. */
  dialogAction?:
    | { dialog: { body: Card } }
    | { actionStatus: { statusCode: string; userFacingMessage?: string } };
}

/** A message, as the app sends it or an event carries it. */
export interface ChatMessage {
  name?: string;
  text?: string;
  /** The text without the app's mention; Chat fills it in events. */
  argumentText?: string;
  cardsV2?: CardWithId[];
  /** Set in an event when the person used a slash command the console lists. */
  slashCommand?: { commandId: string };
  sender?: ChatUser;
  space?: ChatSpace;
  thread?: { name?: string; threadKey?: string };
  privateMessageViewer?: ChatUser;
  actionResponse?: ActionResponse;
}

/**
 * An interaction event Chat sends to the app's HTTP endpoint. A slash command arrives as `MESSAGE`
 * with `message.slashCommand`; a quick command as `APP_COMMAND` with `appCommandMetadata`; a button
 * press as `CARD_CLICKED`, its parameters in `common.parameters`.
 */
export interface ChatEvent {
  type:
    | 'MESSAGE'
    | 'ADDED_TO_SPACE'
    | 'REMOVED_FROM_SPACE'
    | 'CARD_CLICKED'
    | 'APP_COMMAND'
    | 'APP_HOME'
    | 'SUBMIT_FORM'
    | string;
  eventTime?: string;
  message?: ChatMessage;
  user?: ChatUser;
  space?: ChatSpace;
  action?: { actionMethodName?: string; parameters?: Array<{ key: string; value: string }> };
  common?: {
    userLocale?: string;
    hostApp?: string;
    timeZone?: { id: string; offset?: number };
    /** The function the clicked button named, and its parameters. */
    invokedFunction?: string;
    parameters?: Record<string, string>;
    /** What the person entered in a dialog, by the input's name. */
    formInputs?: Record<string, { stringInputs?: { value: string[] } }>;
  };
  appCommandMetadata?: { appCommandId: number; appCommandType: string };
  isDialogEvent?: boolean;
  /** `REQUEST_DIALOG` when a button asks for a dialog, `SUBMIT_DIALOG` when one is submitted. */
  dialogEventType?: 'REQUEST_DIALOG' | 'SUBMIT_DIALOG' | 'CANCEL_DIALOG' | string;
}

/** Whether the space is a direct message between the app and one person. */
export function isDirectMessage(space: ChatSpace | undefined): boolean {
  if (space === undefined) return false;
  return space.spaceType === 'DIRECT_MESSAGE' || space.type === 'DM';
}
