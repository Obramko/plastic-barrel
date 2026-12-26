import type { QueuePreset } from '../queues.ts';
import type { Language } from '../settings.ts';

/** Why a printer does not take an action now, in the codes of the control routes. */
export type PrintRefusal =
  | 'offline'
  | 'not_ready'
  | 'start_in_progress'
  | 'action_in_progress'
  | 'action_waiting'
  | 'stop_in_progress'
  | 'needs_check'
  | 'no_print'
  | 'not_paused'
  | 'already_paused'
  | 'not_at_change'
  | 'filament_change_open'
  | 'printing';

/** The permissions a command may lack, by the names the app gives them. */
export type CommandPermission =
  | 'commands.give'
  | 'prints.pause'
  | 'prints.cancel'
  | 'prints.start'
  | 'queues.rows'
  | 'queues.manage'
  | 'orders.manage'
  | 'printers.operate'
  | 'printers.maintain';

/** What the farm says while it proposes something and does it (bot commands spec). */
export interface CommandTexts {
  somethingElse: string;
  anotherNumber: string;
  cancel: string;
  no: string;
  back: string;
  change: string;
  /** The names of the preset queues, as the app shows them. */
  presets: Record<QueuePreset, string>;
  /** Something changed between the card and the press, so the app refused. */
  movedOn: string;
  /** The same about some of the things a command named. */
  notDone(what: readonly string[]): string;
  /** The pause a button would end is not the one in force any more. */
  pauseOver(what: readonly string[]): string;
  /** What the card took from words instead of digits. */
  fromWords(count: number): string;
  /** What the card took from a text the person forwarded. */
  fromForwarded(what: string): string;
  /** Nothing at the farm has the name; the question says what is asked for. */
  unknown(words: string, question: string): string;
  /** Several things have the name. */
  unclear(words: string, question: string): string;
  missing(permission: CommandPermission): string;
  /** The person may not see what the action is about. */
  noAccess: string;
  writeNumber: string;
  writeName: string;
  notUnderstood(words: string): string;
  /** The person said no. */
  stopped: string;
  outOfDate: string;
  /** Above a new card, when the farm is not as the last one said. */
  changed: string;
  /** Under a command the printer has not taken for long. */
  lookAtPrinter: string;
  /** An act broke off, so nobody knows whether it was done. */
  brokeOff: string;
  /** In the place of a card that was sent once more. */
  askedAgain: string;
  /** A message that is a command and still gives none. */
  unread: string;
  notOffered: string;
  newOrder: string;
  needsText: string;
  /** The message asked for two actions; the first is proposed. */
  oneAtATime: string;
  privately: string;
  /** The AI did not answer. */
  notNow: string;
  /** Nothing at the farm is what the person named. */
  nothingFits: string;
  /** The smart mode ran out of steps or time. */
  tooMuch: string;
  /** The farm's smart commands of the day are used up, so the simple mode answers. */
  simpleToday: string;
  whichPrinter(words: string): string;
  noPrinter(words: string): string;
  prints: {
    pause: string;
    resume: string;
    goOn: string;
    cancel: string;
    /** "Tiger: nothing prints there." */
    refused(name: string, why: PrintRefusal): string;
    /** Why the app refused a command, by its code; `answer` stands in for a code without words. */
    refusedAs(name: string, code: string, answer: string): string;
    /** The printer took the command and did not do it. */
    failed(name: string, answer: string): string;
    /** What a printer prints, and when it ends. */
    prints(what: string, endsAt: string | null): string;
    /** The pass under way of a file that repeats its plate; `planned` is null while it is open. */
    pass(number: number, planned: number | null): string;
    /** What a cancel does to a file that repeats its plate. */
    stopsPasses(pass: string): string;
    pauseOne(name: string, what: string): string;
    pauseMany(count: number): string;
    resumeOne(name: string, what: string): string;
    resumeMany(count: number): string;
    heats: string;
    pauseFirst(name: string, what: string): string;
    pausedNow(name: string): string;
    oneCancel: string;
    paused(name: string): string;
    resumed(name: string): string;
    cancelled(name: string): string;
    /** Klipper runs another command first. */
    waits(name: string): string;
    /** The print ended before Klipper took the command. */
    ended(name: string): string;
    unknown(name: string): string;
  };
  rows: {
    whichPart: string;
    whichPlate: string;
    whichPrinter: string;
    whichLocation: string;
    whichQueue: string;
    whichOrder: string;
    whichColour: string;
    whichMaterial: string;
    noPlate(part: string): string;
    onlyMixed(part: string): string;
    howMany(part: string): string;
    /** "Handle, 20 pcs" */
    pieces(part: string, count: number): string;
    isForOrder(order: string, left: number, part: string): string;
    /** An order as an answer, with what it still needs. */
    orderNeeds(order: string, left: number): string;
    forOrder: string;
    outside: string;
    sharesCount(queue: string, part: string, order: string): string;
    mayMake(queue: string, count: number): string;
    moreOutside(count: number): string;
    alreadyIn(queue: string, part: string, order: string): string;
    changeLimit(count: number | null): string;
    limitCard(queue: string, before: number | null, after: number | null): string;
    addTo(queue: string): string;
    outsideOrders(parts: string): string;
    ofOrder(part: string, order: string, count: number | null, left: number): string;
    plates(names: string): string;
    colour(text: string, asOrder: boolean): string;
    anyColour: string;
    chosenFilaments: string;
    or: string;
    add: string;
    save: string;
    added(queue: string): string;
    limited(queue: string, count: number | null): string;
    remove: string;
    putBack(count: number | null): string;
    removed(queue: string): string;
    tooLate(queue: string): string;
    whatToChange: string;
    number: string;
    queue: string;
    order: string;
    colourButton: string;
    platesButton: string;
    allPlates: string;
  };
  work: {
    whatToPause: string;
    whatToResume: string;
    /** What a word may mean, told apart by its kind. */
    asPart(name: string): string;
    asProduct(name: string): string;
    asQueue(name: string): string;
    asOrder(name: string): string;
    asPrint(printer: string): string;
    /** What stops or goes on, inside a sentence. */
    part(name: string): string;
    product(name: string): string;
    queue(name: string): string;
    row(part: string, queue: string): string;
    order(name: string): string;
    noRow(part: string, queue: string): string;
    /** `until` is a day with a time, or null for no end. */
    pause(what: readonly string[], until: string | null): string;
    resume(what: readonly string[]): string;
    printsFinish: string;
    orderNoEnd: string;
    passed(at: string): string;
    alreadyPaused(what: string): string;
    notPaused(what: string): string;
    paused(what: readonly string[], until: string | null): string;
    resumed(what: readonly string[]): string;
  };
  made: {
    whichPart: string;
    whichOrder(part: string, count: number): string;
    orderNow(order: string, made: number): string;
    none(part: string): string;
    card(part: string, order: string, before: number, after: number): string;
    willBeDone: string;
    willOpen: string;
    same(part: string, order: string, made: number): string;
    save: string;
    addInstead(count: number): string;
    setInstead(count: number): string;
    saved(part: string, order: string, made: number): string;
    changedSince(made: number): string;
    whoMay(names: readonly string[]): string;
  };
  /** A printer, or one head of a printer with several: "Tiger, T0". */
  head(printer: string, tool: number | null): string;
  whichHead(printer: string): string;
  noHead(printer: string, tool: number): string;
  spools: {
    /** `filament` is what the spools offered have in common; null for several filaments. */
    which(head: string, filament: string | null): string;
    unknownFilament(words: string): string;
    noNumber(spool: number): string;
    /** Spoolman has no spool of what was named. */
    none(filament: string): string;
    /** The head has the spool already; `only` when Spoolman has no other of that filament. */
    already(head: string, spool: string, only: boolean): string;
    /** Another printer prints from it. */
    inUse(spool: string, printer: string): string;
    noSpoolman: string;
    /** What a head has now, under the question or on a button. */
    now(spool: string): string;
    fresh: string;
    left(grams: number): string;
    onPrinter(printer: string): string;
    card(head: string, spool: string): string;
    takenFrom(printer: string): string;
    save: string;
    saved(head: string, spool: string): string;
    putBack(id: string): string;
    changedSince(head: string): string;
    noAnswer: string;
    /** The printer's macro did not take the spool for the head. */
    notTaken(head: string): string;
  };
  filament: {
    load: string;
    unload: string;
    loadCard(head: string, tempC: number): string;
    unloadCard(head: string, tempC: number): string;
    /** The temperature is that of the last print on the head. */
    asLastPrint: string;
    putInFirst: string;
    goesManual: string;
    howHot(head: string): string;
    noLastPrint: string;
    degrees(tempC: number): string;
    anotherTemp: string;
    loading(head: string, tempC: number): string;
    unloading(head: string, tempC: number): string;
    loaded(head: string): string;
    unloaded(head: string): string;
    stillHot: string;
    noMacro(printer: string): string;
    /** The printer's macro names no head, so it works on the active one only. */
    onlyActive(printer: string, tool: number): string;
  };
}

const PERMISSIONS: Record<Language, Record<CommandPermission, string>> = {
  en: {
    'commands.give': 'Give commands to the bot',
    'prints.pause': 'Pause and resume prints',
    'prints.cancel': 'Cancel prints',
    'prints.start': 'Start prints',
    'queues.rows': 'Add rows to queues',
    'queues.manage': 'Manage queues',
    'orders.manage': 'Manage orders',
    'printers.operate': 'Operate printers',
    'printers.maintain': 'Maintain printers',
  },
  uk: {
    'commands.give': 'Давати команди боту',
    'prints.pause': 'Ставити друк на паузу й продовжувати',
    'prints.cancel': 'Скасовувати друк',
    'prints.start': 'Запускати друк',
    'queues.rows': 'Додавати рядки в черги',
    'queues.manage': 'Керувати чергами',
    'orders.manage': 'Керувати замовленнями',
    'printers.operate': 'Працювати з принтерами',
    'printers.maintain': 'Обслуговувати принтери',
  },
};

const REFUSALS: Record<Language, Record<PrintRefusal, string>> = {
  en: {
    offline: 'the farm cannot reach it now',
    not_ready: 'Klipper is not ready there',
    start_in_progress: 'a print is starting there, try again when it runs',
    action_in_progress: 'another action is under way there',
    action_waiting: 'an earlier pause or cancel still waits there',
    stop_in_progress: 'an emergency stop or a restart is finishing there',
    needs_check: 'it waits for a check',
    no_print: 'nothing prints there',
    not_paused: 'its print is not paused',
    already_paused: 'its print is already paused',
    not_at_change: 'its pause is not a filament change, and you may go on only from one',
    filament_change_open: 'a filament change is open there, finish it at the printer or in the app',
    printing: 'a print runs there',
  },
  uk: {
    offline: 'ферма зараз не має з ним зв’язку',
    not_ready: 'Klipper там не готовий',
    start_in_progress: 'там саме запускається друк, спробуйте, коли він піде',
    action_in_progress: 'там саме виконується інша дія',
    action_waiting: 'там ще чекає попередня пауза чи скасування',
    stop_in_progress: 'там саме завершується аварійна зупинка чи перезапуск',
    needs_check: 'він чекає перевірки',
    no_print: 'там нічого не друкується',
    not_paused: 'його друк не на паузі',
    already_paused: 'його друк уже на паузі',
    not_at_change: 'це не пауза на заміну філаменту, а вам можна продовжувати лише з такої',
    filament_change_open:
      'там триває заміна філаменту, завершіть її біля принтера або в застосунку',
    printing: 'там триває друк',
  },
};

const TEXTS: Record<Language, CommandTexts> = {
  en: {
    somethingElse: 'Something else',
    anotherNumber: 'Another number',
    back: 'Back',
    change: 'Change…',
    presets: { manual: 'Manual', day: 'Day', night: 'Night', rest: 'The rest' },
    movedOn: 'This did not work: something at the farm changed meanwhile. Write it once more.',
    notDone: (what) => `This did not work, something at the farm changed: ${what.join(', ')}.`,
    pauseOver: (what) => `That pause is over already: ${what.join(', ')}.`,
    fromWords: (count) => `I understood the number from words: ${count}`,
    fromForwarded: (what) => `From the forwarded text: ${what}`,
    unknown: (words, question) => `The farm has no “${words}”. ${question}`,
    unclear: (words, question) => `“${words}” fits several. ${question}`,
    cancel: 'Cancel',
    no: 'No',
    missing: (permission) =>
      `You may not do this: it takes the permission “${PERMISSIONS.en[permission]}”.`,
    noAccess: 'You may not see what this is about, so I cannot do it for you.',
    writeNumber: 'Write the number in digits.',
    writeName: 'Write the name.',
    notUnderstood: (words) => `I did not understand “${words}”.`,
    stopped: 'All right, nothing changes.',
    outOfDate: 'This is out of date. Write it once more.',
    changed: 'This changed meanwhile, look once more.',
    lookAtPrinter: 'It has been a while. Look at the printer.',
    brokeOff: 'This broke off. Check in the app whether it was done.',
    askedAgain: 'I ask about this once more below.',
    unread:
      'I did not understand what to do. Write it like this: “put 40 handles into Night” or “pause Tiger”.',
    notOffered:
      'I cannot do this from a message. I can put parts into a queue, pause and resume, cancel a print, correct how many parts are made, write down a changed spool, and load or unload filament.',
    newOrder: 'I cannot add an order from a message yet. In the app: Orders, then New order.',
    needsText: 'I do not have the text you mean. Forward it to me here, or write what is in it.',
    oneAtATime: 'I took only the first thing. Write the other one in a message of its own.',
    privately: 'I take commands only in a private chat. Write to me there.',
    notNow:
      'The AI does not answer, so I cannot read commands now. In the app: Queues, Orders, or the page of the printer.',
    nothingFits: 'I looked, and nothing at the farm fits this.',
    tooMuch:
      'I did not manage to work this out, so I propose nothing. Name the printers or the parts, for example “pause Tiger and Luna”.',
    simpleToday:
      'The farm has used up its smart commands for 24 hours, so I read this the simple way: only what you name.',
    whichPrinter: (words) => `Which printer is “${words}”?`,
    noPrinter: (words) => `I know no printer “${words}”. Which one is it?`,
    prints: {
      pause: 'Pause',
      resume: 'Resume',
      goOn: 'Continue the print',
      cancel: 'Cancel the print',
      refused: (name, why) => `${name}: ${REFUSALS.en[why]}.`,
      refusedAs: (name, code, answer) => {
        const why = REFUSALS.en[code as PrintRefusal];
        return why === undefined ? `${name} did not do it. It says: ${answer}` : `${name}: ${why}.`;
      },
      failed: (name, answer) => `${name} did not do it. It says: ${answer}`,
      prints: (what, endsAt) =>
        endsAt === null ? `It prints ${what}.` : `It prints ${what}, until about ${endsAt}.`,
      pass: (number, planned) => `pass ${number}${planned === null ? '' : ` of ${planned}`}`,
      stopsPasses: (pass) =>
        `Cancelling stops the whole file, now at ${pass}. The passes already printed count.`,
      pauseOne: (name, what) => `Pause ${name}? ${what}`,
      pauseMany: (count) => `Pause ${count} printers?`,
      resumeOne: (name, what) => `Go on with the print on ${name}? ${what}`,
      resumeMany: (count) => `Go on with the prints on ${count} printers?`,
      heats: 'The nozzle heats up first.',
      pauseFirst: (name, what) => `Pause ${name} first? ${what}`,
      pausedNow: (name) => `${name} is paused. What next?`,
      oneCancel: 'One message cancels one print. Write which printer first.',
      paused: (name) => `${name} is paused.`,
      resumed: (name) => `${name} prints on.`,
      cancelled: (name) => `The print on ${name} is cancelled.`,
      waits: (name) =>
        `${name} has not taken it yet: Klipper finishes another command first. I will write here when it does.`,
      ended: (name) => `${name}: the print ended before that.`,
      unknown: (name) => `${name} has not answered. Look at the printer.`,
    },
    rows: {
      whichPart: 'Which part?',
      whichPlate: 'Which plate?',
      whichPrinter: 'Which printer?',
      whichLocation: 'At which location?',
      whichQueue: 'Which queue?',
      whichOrder: 'Which order is it for?',
      whichColour: 'Which colour?',
      whichMaterial: 'Which material?',
      noPlate: (part) => `The farm has no plate that prints ${part}.`,
      onlyMixed: (part) => `${part} prints only together with other parts. Which plate?`,
      howMany: (part) => `How many? ${part}`,
      pieces: (part, count) => `${part}, ${count} pcs`,
      isForOrder: (order, left, part) =>
        `Is it for the order “${order}”? It still needs ${left} pcs: ${part}`,
      orderNeeds: (order, left) => `${order}, needs ${left}`,
      forOrder: 'For the order',
      outside: 'Outside orders',
      sharesCount: (queue, part, order) =>
        `${queue} already prints ${part} for “${order}”, and the queues share its count. What did you mean?`,
      mayMake: (queue, count) => `${queue} may make up to ${count}`,
      moreOutside: (count) => `${count} more outside the order`,
      alreadyIn: (queue, part, order) => `${queue} already has ${part} for “${order}”.`,
      changeLimit: (count) =>
        count === null ? 'Take its limit away' : `Change its limit to ${count}`,
      limitCard: (queue, before, after) =>
        `Change the limit in ${queue} from ${before ?? 'none'} to ${after ?? 'none'}?`,
      addTo: (queue) => `Add to the queue ${queue}, last?`,
      outsideOrders: (parts) => `${parts}, outside orders`,
      ofOrder: (part, order, count, left) =>
        count === null
          ? `${part} for “${order}”, all ${left} it needs`
          : `${part} for “${order}”, at most ${count} of the ${left} it needs`,
      plates: (names) => `Plates: ${names}`,
      colour: (text, asOrder) => `Colour: ${text}${asOrder ? ', as in the order' : ''}`,
      anyColour: 'any',
      chosenFilaments: 'the chosen filaments',
      or: ' or ',
      add: 'Add',
      save: 'Save',
      added: (queue) => `Added to ${queue}, last.`,
      limited: (queue, count) => `The limit in ${queue} is now ${count ?? 'none'}.`,
      remove: 'Remove from the queue',
      putBack: (count) => (count === null ? 'Take the limit away' : `Put ${count} back`),
      removed: (queue) => `Removed from ${queue}.`,
      tooLate: (queue) => `It already prints from ${queue}, so it stays there.`,
      whatToChange: 'What to change?',
      number: 'Number',
      queue: 'Queue',
      order: 'Order',
      colourButton: 'Colour',
      platesButton: 'Plates',
      allPlates: 'All that fit',
    },
    work: {
      whatToPause: 'What to pause?',
      whatToResume: 'What to go on with?',
      asPart: (name) => `${name} (part)`,
      asProduct: (name) => `${name} (product)`,
      asQueue: (name) => `${name} (queue)`,
      asOrder: (name) => `${name} (order)`,
      asPrint: (printer) => `The print on ${printer}`,
      part: (name) => `${name} in every queue`,
      product: (name) => `everything for ${name}`,
      queue: (name) => `the queue ${name}`,
      row: (part, queue) => `${part} in ${queue}`,
      order: (name) => `the order “${name}”`,
      noRow: (part, queue) => `${queue} has no ${part}.`,
      pause: (what, until) => `Pause ${what.join(', ')}${until === null ? '' : ` until ${until}`}?`,
      resume: (what) => `Go on with ${what.join(', ')}?`,
      printsFinish: 'What prints now is finished.',
      orderNoEnd: 'An order waits until someone resumes it, without an end.',
      passed: (at) => `${at} has already passed.`,
      alreadyPaused: (what) => `${what}: already paused.`,
      notPaused: (what) => `${what}: not paused.`,
      paused: (what, until) =>
        `Paused${until === null ? '' : ` until ${until}`}: ${what.join(', ')}.`,
      resumed: (what) => `Goes on: ${what.join(', ')}.`,
    },
    made: {
      whichPart: 'Which part did you count?',
      whichOrder: (part, count) => `${part}, ${count}: which order is it for?`,
      orderNow: (order, made) => `${order}, now ${made}`,
      none: (part) =>
        `No open order has ${part}, and none done in the last 30 days had it. Nothing changes.`,
      card: (part, order, before, after) =>
        `${part} made for “${order}”: was ${before}, will be ${after}.`,
      willBeDone: 'The order will be done.',
      willOpen: 'The order is done and will open again.',
      same: (part, order, made) => `${part} made for “${order}” is ${made} already.`,
      save: 'Save',
      addInstead: (count) => `Add ${count} instead`,
      setInstead: (count) => `${count} in all`,
      saved: (part, order, made) => `Saved. ${part} made for “${order}”: ${made}.`,
      changedSince: (made) => `The number has changed since, it is ${made} now. It stays.`,
      whoMay: (names) => `These people have it: ${names.join(', ')}.`,
    },
    head: (printer, tool) => (tool === null ? printer : `${printer}, T${tool}`),
    whichHead: (printer) => `Which head of ${printer}?`,
    noHead: (printer, tool) => `${printer} has no head T${tool}.`,
    spools: {
      which: (head, filament) =>
        `Which spool is on ${head} now?${filament === null ? '' : ` ${filament}`}`,
      unknownFilament: (words) => `Spoolman has no filament “${words}”.`,
      noNumber: (spool) => `Spoolman has no spool №${spool}.`,
      none: (filament) => `Spoolman has no spool of this filament: ${filament}.`,
      already: (head, spool, only) =>
        only
          ? `${head} already has ${spool}, and Spoolman has no other spool of it.`
          : `${head} already has ${spool}.`,
      inUse: (spool, printer) => `${spool} is on ${printer}, which prints from it.`,
      noSpoolman:
        'The farm has no Spoolman, so I have no spools to pick from. In the app: the page of the printer, then Filament.',
      now: (spool) => `Now there: ${spool}`,
      fresh: 'new',
      left: (grams) => `${grams} g left`,
      onPrinter: (printer) => `on ${printer} now`,
      card: (head, spool) => `Write down that ${head} has ${spool} now?`,
      takenFrom: (printer) => `It comes off ${printer}.`,
      save: 'Write it down',
      saved: (head, spool) => `Written down: ${head} has ${spool}.`,
      putBack: (id) => `Put №${id} back`,
      changedSince: (head) => `${head} has another spool by now. I leave it as it is.`,
      noAnswer: 'Spoolman does not answer, so nothing is written down. Try again in a minute.',
      notTaken: (head) => `${head}: the printer did not take the spool for this head.`,
    },
    filament: {
      load: 'Load',
      unload: 'Unload',
      loadCard: (head, tempC) => `Load filament: ${head}? The nozzle heats to ${tempC} °C.`,
      unloadCard: (head, tempC) => `Unload filament: ${head}? The nozzle heats to ${tempC} °C.`,
      asLastPrint: 'That is the temperature of the last print there.',
      putInFirst: 'Put the filament into the head before you press.',
      goesManual: 'The printer goes to manual mode.',
      howHot: (head) => `${head}: how hot should the nozzle be?`,
      noLastPrint: 'The farm knows no last print there.',
      degrees: (tempC) => `${tempC} °C`,
      anotherTemp: 'Another temperature',
      loading: (head, tempC) =>
        `${head} heats to ${tempC} °C and loads the filament. I will write here when it is done.`,
      unloading: (head, tempC) =>
        `${head} heats to ${tempC} °C and unloads the filament. I will write here when it is done.`,
      loaded: (head) => `${head}: the filament is loaded.`,
      unloaded: (head) => `${head}: the filament is unloaded.`,
      stillHot: 'The nozzle may still be hot. You can switch it off on the page of the printer.',
      noMacro: (printer) =>
        `${printer} has no macro for this. It is set in the app, in the maintenance settings of the printer.`,
      onlyActive: (printer, tool) =>
        `${printer} can do this only with the active head, T${tool} now.`,
    },
  },
  uk: {
    somethingElse: 'Інше',
    anotherNumber: 'Інша кількість',
    back: 'Назад',
    change: 'Змінити…',
    presets: { manual: 'Ручна', day: 'День', night: 'Ніч', rest: 'Решта' },
    movedOn: 'Не вийшло: на фермі тим часом щось змінилося. Напишіть ще раз.',
    notDone: (what) => `Не вийшло, на фермі щось змінилося: ${what.join(', ')}.`,
    pauseOver: (what) => `Та пауза вже закінчилася: ${what.join(', ')}.`,
    fromWords: (count) => `Кількість зрозумів зі слів: ${count}`,
    fromForwarded: (what) => `З пересланого тексту: ${what}`,
    unknown: (words, question) => `На фермі немає «${words}». ${question}`,
    unclear: (words, question) => `«${words}» підходить до кількох. ${question}`,
    cancel: 'Скасувати',
    no: 'Ні',
    missing: (permission) => `Вам цього не можна: потрібен дозвіл «${PERMISSIONS.uk[permission]}».`,
    noAccess: 'Вам не можна бачити те, про що тут мова, тож я не можу цього зробити.',
    writeNumber: 'Напишіть число цифрами.',
    writeName: 'Напишіть назву.',
    notUnderstood: (words) => `Не зрозумів «${words}».`,
    stopped: 'Гаразд, нічого не змінюю.',
    outOfDate: 'Це вже неактуально. Напишіть ще раз.',
    changed: 'Тим часом дещо змінилося, гляньте ще раз.',
    lookAtPrinter: 'Минуло вже чимало часу. Гляньте на принтер.',
    brokeOff: 'Дія обірвалася. Перевірте в застосунку, чи її виконано.',
    askedAgain: 'Питаю про це ще раз нижче.',
    unread:
      'Не зрозумів, що зробити. Напишіть, наприклад: «додай 40 держаків у Ніч» або «постав Tiger на паузу».',
    notOffered:
      'Цього я не можу зробити з повідомлення. Можу додати деталі в чергу, поставити на паузу й продовжити, скасувати друк, виправити, скільки деталей зроблено, записати нову котушку, завантажити чи вивантажити філамент.',
    newOrder:
      'Додавати замовлення з повідомлення я ще не вмію. У застосунку: «Замовлення», далі «Нове замовлення».',
    needsText: 'Не бачу тексту, про який мова. Перешліть його сюди або напишіть, що в ньому.',
    oneAtATime: 'Беруся лише за перше. Друге напишіть окремим повідомленням.',
    privately: 'Команди я приймаю лише в приватному чаті. Напишіть мені туди.',
    notNow:
      'ШІ не відповідає, тож зараз я не можу читати команди. У застосунку: «Черги», «Замовлення» або сторінка принтера.',
    nothingFits: 'Пошукав, але на фермі нічого такого немає.',
    tooMuch:
      'Не зміг розібратися з цим, тож нічого не пропоную. Назвіть принтери або деталі, наприклад «постав Tiger і Luna на паузу».',
    simpleToday:
      'Розумні команди ферми на 24 години вичерпано, тож читаю просто: лише те, що ви назвали.',
    whichPrinter: (words) => `Який принтер «${words}»?`,
    noPrinter: (words) => `Не знаю принтера «${words}». Який це?`,
    prints: {
      pause: 'Пауза',
      resume: 'Продовжити',
      goOn: 'Продовжити друк',
      cancel: 'Скасувати друк',
      refused: (name, why) => `${name}: ${REFUSALS.uk[why]}.`,
      refusedAs: (name, code, answer) => {
        const why = REFUSALS.uk[code as PrintRefusal];
        return why === undefined
          ? `${name} цього не зробив. Відповідь принтера: ${answer}`
          : `${name}: ${why}.`;
      },
      failed: (name, answer) => `${name} цього не зробив. Відповідь принтера: ${answer}`,
      prints: (what, endsAt) =>
        endsAt === null ? `Друкує ${what}.` : `Друкує ${what}, приблизно до ${endsAt}.`,
      pass: (number, planned) => `прохід ${number}${planned === null ? '' : ` з ${planned}`}`,
      stopsPasses: (pass) =>
        `Скасування зупинить увесь файл, зараз ${pass}. Уже надруковані проходи зарахуються.`,
      pauseOne: (name, what) => `Поставити ${name} на паузу? ${what}`,
      pauseMany: (count) => `Поставити на паузу принтери (${count})?`,
      resumeOne: (name, what) => `Продовжити друк на ${name}? ${what}`,
      resumeMany: (count) => `Продовжити друк на принтерах (${count})?`,
      heats: 'Спершу нагріється сопло.',
      pauseFirst: (name, what) => `Спершу поставити ${name} на паузу? ${what}`,
      pausedNow: (name) => `${name} на паузі. Що далі?`,
      oneCancel: 'Одне повідомлення скасовує один друк. Напишіть, на якому принтері спершу.',
      paused: (name) => `${name} на паузі.`,
      resumed: (name) => `${name} друкує далі.`,
      cancelled: (name) => `Друк на ${name} скасовано.`,
      waits: (name) =>
        `${name} ще не взяв команду: Klipper спершу завершує іншу. Напишу тут, коли візьме.`,
      ended: (name) => `${name}: друк закінчився раніше.`,
      unknown: (name) => `${name} не відповів. Гляньте на принтер.`,
    },
    rows: {
      whichPart: 'Яка це деталь?',
      whichPlate: 'Яка плита?',
      whichPrinter: 'Який принтер?',
      whichLocation: 'У якій локації?',
      whichQueue: 'У яку чергу?',
      whichOrder: 'Для якого це замовлення?',
      whichColour: 'Який колір?',
      whichMaterial: 'Який матеріал?',
      noPlate: (part) => `На фермі немає плити, що друкує ${part}.`,
      onlyMixed: (part) => `${part} друкується лише разом з іншими деталями. Яка плита?`,
      howMany: (part) => `Скільки? ${part}`,
      pieces: (part, count) => `${part}, ${count} шт.`,
      isForOrder: (order, left, part) =>
        `Це для замовлення «${order}»? Йому ще треба ${left} шт.: ${part}`,
      orderNeeds: (order, left) => `${order}, треба ${left}`,
      forOrder: 'Для замовлення',
      outside: 'Поза замовленнями',
      sharesCount: (queue, part, order) =>
        `Черга «${queue}» вже друкує ${part} для «${order}», а лічильник у черг спільний. Що ви мали на увазі?`,
      mayMake: (queue, count) => `«${queue}» зробить до ${count}`,
      moreOutside: (count) => `Ще ${count} поза замовленням`,
      alreadyIn: (queue, part, order) => `У черзі «${queue}» вже є ${part} для «${order}».`,
      changeLimit: (count) =>
        count === null ? 'Зняти обмеження' : `Змінити обмеження на ${count}`,
      limitCard: (queue, before, after) =>
        `Змінити обмеження в черзі «${queue}»: було ${before ?? 'без обмеження'}, буде ${after ?? 'без обмеження'}?`,
      addTo: (queue) => `Додати в чергу «${queue}», останнім?`,
      outsideOrders: (parts) => `${parts}, поза замовленнями`,
      ofOrder: (part, order, count, left) =>
        count === null
          ? `${part} для «${order}», усі ${left}, яких бракує`
          : `${part} для «${order}», щонайбільше ${count} з ${left}, яких бракує`,
      plates: (names) => `Плити: ${names}`,
      colour: (text, asOrder) => `Колір: ${text}${asOrder ? ', як у замовленні' : ''}`,
      anyColour: 'будь-який',
      chosenFilaments: 'вибрані філаменти',
      or: ' або ',
      add: 'Додати',
      save: 'Зберегти',
      added: (queue) => `Додано в чергу «${queue}», останнім.`,
      limited: (queue, count) => `Обмеження в черзі «${queue}» тепер: ${count ?? 'немає'}.`,
      remove: 'Прибрати з черги',
      putBack: (count) => (count === null ? 'Зняти обмеження' : `Повернути ${count}`),
      removed: (queue) => `Прибрано з черги «${queue}».`,
      tooLate: (queue) => `З черги «${queue}» це вже друкується, тож рядок лишився.`,
      whatToChange: 'Що змінити?',
      number: 'Кількість',
      queue: 'Черга',
      order: 'Замовлення',
      colourButton: 'Колір',
      platesButton: 'Плити',
      allPlates: 'Усі, що підходять',
    },
    work: {
      whatToPause: 'Що поставити на паузу?',
      whatToResume: 'Що продовжити?',
      asPart: (name) => `${name} (деталь)`,
      asProduct: (name) => `${name} (виріб)`,
      asQueue: (name) => `${name} (черга)`,
      asOrder: (name) => `${name} (замовлення)`,
      asPrint: (printer) => `Друк на ${printer}`,
      part: (name) => `${name} в усіх чергах`,
      product: (name) => `усе для ${name}`,
      queue: (name) => `черга «${name}»`,
      row: (part, queue) => `${part} у черзі «${queue}»`,
      order: (name) => `замовлення «${name}»`,
      noRow: (part, queue) => `У черзі «${queue}» немає ${part}.`,
      pause: (what, until) =>
        `Поставити на паузу${until === null ? '' : ` до ${until}`}: ${what.join(', ')}?`,
      resume: (what) => `Продовжити: ${what.join(', ')}?`,
      printsFinish: 'Те, що вже друкується, додрукується до кінця.',
      orderNoEnd: 'Замовлення чекатиме, доки хтось його не продовжить: терміну в нього немає.',
      passed: (at) => `${at}: цей час уже минув.`,
      alreadyPaused: (what) => `${what}: уже на паузі.`,
      notPaused: (what) => `${what}: не на паузі.`,
      paused: (what, until) =>
        `На паузі${until === null ? '' : ` до ${until}`}: ${what.join(', ')}.`,
      resumed: (what) => `Працює далі: ${what.join(', ')}.`,
    },
    made: {
      whichPart: 'Яку деталь ви порахували?',
      whichOrder: (part, count) => `${part}, ${count} шт.: для якого це замовлення?`,
      orderNow: (order, made) => `${order}, зараз ${made}`,
      none: (part) =>
        `${part}: немає ні відкритого замовлення з цією деталлю, ні виконаного за останні 30 днів. Нічого не змінено.`,
      card: (part, order, before, after) =>
        `${part}, зроблено для «${order}»: було ${before}, буде ${after}.`,
      willBeDone: 'Замовлення стане виконаним.',
      willOpen: 'Замовлення виконане і знову відкриється.',
      same: (part, order, made) => `${part}, зроблено для «${order}»: уже ${made}.`,
      save: 'Зберегти',
      addInstead: (count) => `Натомість додати ${count}`,
      setInstead: (count) => `Усього ${count}`,
      saved: (part, order, made) => `Збережено. ${part}, зроблено для «${order}»: ${made}.`,
      changedSince: (made) => `Число відтоді змінилося, зараз ${made}. Лишаю як є.`,
      whoMay: (names) => `Він є в: ${names.join(', ')}.`,
    },
    head: (printer, tool) => (tool === null ? printer : `${printer}, T${tool}`),
    whichHead: (printer) => `${printer}: яка голова?`,
    noHead: (printer, tool) => `${printer} не має голови T${tool}.`,
    spools: {
      which: (head, filament) =>
        `${head}: яка котушка там тепер?${filament === null ? '' : ` ${filament}`}`,
      unknownFilament: (words) => `У Spoolman немає філаменту «${words}».`,
      noNumber: (spool) => `У Spoolman немає котушки №${spool}.`,
      none: (filament) => `У Spoolman немає котушки з цим філаментом: ${filament}.`,
      already: (head, spool, only) =>
        only
          ? `${head}: там уже записано ${spool}, а іншої такої котушки в Spoolman немає.`
          : `${head}: там уже записано ${spool}.`,
      inUse: (spool, printer) => `${spool} зараз на принтері ${printer}, і він з неї друкує.`,
      noSpoolman:
        'У ферми немає Spoolman, тож котушок для вибору немає. У застосунку: сторінка принтера, далі «Філамент».',
      now: (spool) => `Зараз там: ${spool}`,
      fresh: 'нова',
      left: (grams) => `лишилось ${grams} г`,
      onPrinter: (printer) => `зараз на ${printer}`,
      card: (head, spool) => `Записати, що тепер там ${spool}: ${head}?`,
      takenFrom: (printer) => `З принтера ${printer} її буде знято.`,
      save: 'Записати',
      saved: (head, spool) => `Записано. ${head}: ${spool}.`,
      putBack: (id) => `Повернути №${id}`,
      changedSince: (head) => `${head}: там уже інша котушка. Лишаю як є.`,
      noAnswer: 'Spoolman не відповідає, тож нічого не записано. Спробуйте за хвилину ще раз.',
      notTaken: (head) => `${head}: принтер не прийняв котушку для цієї голови.`,
    },
    filament: {
      load: 'Завантажити',
      unload: 'Вивантажити',
      loadCard: (head, tempC) => `Завантажити філамент: ${head}? Сопло нагріється до ${tempC} °C.`,
      unloadCard: (head, tempC) =>
        `Вивантажити філамент: ${head}? Сопло нагріється до ${tempC} °C.`,
      asLastPrint: 'Це температура останнього друку там.',
      putInFirst: 'Перш ніж натиснути, вставте філамент у голову.',
      goesManual: 'Принтер перейде в ручний режим.',
      howHot: (head) => `${head}: до скількох градусів гріти сопло?`,
      noLastPrint: 'Останнього друку там ферма не знає.',
      degrees: (tempC) => `${tempC} °C`,
      anotherTemp: 'Інша температура',
      loading: (head, tempC) =>
        `${head}: гріється до ${tempC} °C і завантажує філамент. Напишу тут, коли закінчить.`,
      unloading: (head, tempC) =>
        `${head}: гріється до ${tempC} °C і вивантажує філамент. Напишу тут, коли закінчить.`,
      loaded: (head) => `${head}: філамент завантажено.`,
      unloaded: (head) => `${head}: філамент вивантажено.`,
      stillHot: 'Сопло може бути ще гарячим. Вимкнути його можна на сторінці принтера.',
      noMacro: (printer) =>
        `${printer} не має макроса для цього. Його вказують у застосунку, у налаштуваннях обслуговування принтера.`,
      onlyActive: (printer, tool) =>
        `${printer} може це лише з активною головою, зараз це T${tool}.`,
    },
  },
};

export function commandTexts(language: Language): CommandTexts {
  return TEXTS[language];
}
