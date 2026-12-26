/** What a person can ask the farm for in plain words (bot commands spec, "The list of actions"). */
export type ActionName =
  | 'add_to_queue'
  | 'pause_print'
  | 'resume_print'
  | 'cancel_print'
  | 'pause_work'
  | 'resume_work'
  | 'set_parts_made'
  | 'set_spool'
  | 'load_filament'
  | 'unload_filament';

/** An action as a model is told of it. Calling it only proposes: a person's button does it. */
export interface Action {
  name: ActionName;
  description: string;
  /** The JSON schema of its input; `readDraft` reads what comes back. */
  input: Record<string, unknown>;
}

const NAMED = {
  type: 'object',
  description: 'A thing the person named.',
  properties: {
    words: { type: 'string', description: 'The person’s own words for it, copied.' },
    names: {
      type: 'array',
      items: { type: 'string' },
      description:
        'The farm’s names the words may stand for, copied exactly, the likeliest first. Every one that fits; empty when none does.',
    },
  },
  required: ['words', 'names'],
  additionalProperties: false,
};

const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const named = (description: string) => ({ ...NAMED, description });

const PRINTERS = {
  type: 'array',
  items: named('A printer.'),
  description: 'The printers.',
};

const PRINTER = named('The printer, when the person names one.');

const TOOL = {
  type: 'integer',
  description:
    'The head of the printer, when the person names one: 0 for "T0", 1 for "T1", 0 for "the first head".',
};

const ORDER = named('The order, when the person names one.');

const THINGS = {
  type: 'array',
  items: object(
    {
      what: named('A part, product, queue or order.'),
      queue: named(
        'The queue, when only the part’s row in that queue is meant: "handles in Night".',
      ),
    },
    ['what'],
  ),
  description: 'What to pause or resume.',
};

export const ACTIONS: readonly Action[] = [
  {
    name: 'add_to_queue',
    description:
      'Put a part, or one plate, into a print queue. Fill in only what the person said; the farm asks for the rest.',
    input: object(
      {
        part: named('The part to make.'),
        plate: named('The plate, when the person names a plate and not a part.'),
        count: { type: 'integer', description: 'How many parts.' },
        queue: named('The queue; left out for a printer’s own queue, which `printer` alone names.'),
        printer: named('The printer, when the parts are for that printer or its own queue.'),
        location: named('The location, when the person names one.'),
        order: ORDER,
        colour: named('The colour, when the person names one.'),
        material: named('The material, such as PETG, when the person names one.'),
      },
      [],
    ),
  },
  {
    name: 'pause_print',
    description: 'Pause the print that runs on a printer.',
    input: object({ printers: PRINTERS }, ['printers']),
  },
  {
    name: 'resume_print',
    description: 'Go on with the paused print on a printer.',
    input: object({ printers: PRINTERS }, ['printers']),
  },
  {
    name: 'cancel_print',
    description: 'Cancel the print on one printer.',
    input: object({ printers: PRINTERS }, ['printers']),
  },
  {
    name: 'pause_work',
    description:
      'Stop starting new prints of a part, a product, an order or from a queue. Prints that run go on.',
    input: object(
      {
        things: THINGS,
        until: {
          type: 'string',
          description:
            'When it ends, if the person says so: a local day as YYYY-MM-DD, or a time as YYYY-MM-DDTHH:MM.',
        },
      },
      ['things'],
    ),
  },
  {
    name: 'resume_work',
    description: 'Start printing again a part, a product, an order or a queue that is paused.',
    input: object({ things: THINGS }, ['things']),
  },
  {
    name: 'set_parts_made',
    description: 'Correct how many of a part an order has made, after somebody counted them.',
    input: object(
      {
        part: named('The part that was counted.'),
        count: { type: 'integer', description: 'The number the person gives.' },
        mode: {
          type: 'string',
          enum: ['set', 'add'],
          description: '`set` for a total ("37 handles"), `add` for more ("37 more").',
        },
        order: ORDER,
      },
      ['part', 'count'],
    ),
  },
  {
    name: 'set_spool',
    description:
      'Write down which spool of filament is on a printer now: the person changed it by hand, or is about to. "Change the spool on Tiger to red PETG" and "I put a new spool on Tiger" are this. The printer does nothing.',
    input: object(
      {
        printer: PRINTER,
        tool: TOOL,
        filament: named(
          'The filament on the new spool, as the person says it: its name, maker, material or colour.',
        ),
        spool: {
          type: 'integer',
          description: 'The number of the new spool, when the person gives it ("spool 41").',
        },
      },
      [],
    ),
  },
  {
    name: 'load_filament',
    description:
      'Load filament into a printer: it heats the nozzle and pulls the filament in. Only when the person asks to load, not when they change a spool.',
    input: object({ printer: PRINTER, tool: TOOL }, []),
  },
  {
    name: 'unload_filament',
    description:
      'Unload the filament from a printer: it heats the nozzle and pushes the filament out. Only when the person asks to unload or take the filament out, not when they change a spool.',
    input: object({ printer: PRINTER, tool: TOOL }, []),
  },
];

export function isActionName(value: unknown): value is ActionName {
  return ACTIONS.some(({ name }) => name === value);
}
