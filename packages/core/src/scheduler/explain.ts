import type { BlockedStretch } from '../blocks/model.ts';
import type { PresenceChange } from '../presence/model.ts';
import type { Decision, Option, SchedulerInput, StartDecision, WaitDecision } from './model.ts';

/** "8 h 25 min", "40 min", "0 min", "1 h". Rounds down, so 1 h 59.5 min never reads as "2 h". */
export function formatDuration(seconds: number): string {
  const minutes = Math.floor(Math.abs(seconds) / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "Day shift stays until 23:45", in English, for logs and explanations. */
export function describePresenceChange(
  change: PresenceChange,
  input: Pick<SchedulerInput, 'people'>,
  formatTime: (at: Date) => string,
): string {
  const who = (userId: string) => input.people[userId]?.name ?? userId;
  switch (change.kind) {
    case 'stay_until':
      return `${who(change.userId)} stays until ${formatTime(change.until)}`;
    case 'leave_at':
      return `${who(change.userId)} leaves at ${formatTime(change.at)}`;
    case 'not_coming':
      if (change.userId === null) {
        return `no staffed hours from ${formatTime(change.from)} to ${formatTime(change.to)}`;
      }
      return `${who(change.userId)} is not coming ${formatTime(change.from)} to ${formatTime(change.to)}`;
    case 'coming':
      return `${who(change.userId)} comes ${formatTime(change.from)} to ${formatTime(change.to)}`;
    case 'free':
      return `${who(change.userId)} has time until ${formatTime(change.to)}`;
    case 'busy':
      return `${who(change.userId)} is busy from ${formatTime(change.at)}`;
  }
}

const WAIT_TEXT: Record<Exclude<WaitDecision['reason'], 'print_block'>, string> = {
  no_queue: 'no queue serves it',
  no_filament: 'no filament loaded',
  no_matching_plate: 'no plate matches its tags, loaded filament and queues',
  no_matching_colour: "no loaded filament matches the order's colours",
  starts_by_hand_only: 'the plates that would serve start by hand only',
  no_demand: 'no open order needs a plate',
  over_power_capacity: 'its start cost is more than its power source can take',
  guard_vetoed: 'a guard vetoed every plate',
  cancelled_by_person: 'cancelled by a person',
  start_failed: 'its last start failed',
  better_plate_available: 'a better plate is available',
  awaits_shift_end: 'it waits for an answer about the end of a shift',
};

const MEASUREMENT_SKIPPED_TEXT: Record<NonNullable<StartDecision['measurementSkipped']>, string> = {
  would_add_idle: 'would add idle time',
  deadline_at_risk: 'deadline at risk',
  block: 'print block',
  waiting_for_power: 'waiting for a power slot',
};

/** Kits short, whole or to a tenth. */
const kits = (count: number) => (Number.isInteger(count) ? `${count}` : count.toFixed(1));

/** How many parts a plate gives to orders. */
const partsOf = (o: Option) =>
  o.allocation.reduce(
    (sum, share) => sum + Object.values(share.parts).reduce((n, count) => n + count, 0),
    0,
  );

/**
 * Why a plate of the same priority as the chosen one was passed over, so every such plate in a
 * decision has its reason (scheduler spec 6.2, 18.10): the balanced kits key, the cost and what
 * makes it up, or the tie-break that settled a cost level to the minute.
 */
function levelReason(other: Option, chosen: Option): string {
  if (other.kitsShort !== chosen.kitsShort) {
    return `balanced kits rank first: its parts are ${kits(other.kitsShort)} kits short, the chosen plate's ${kits(chosen.kitsShort)}`;
  }
  const idleS = other.costS - chosen.costS;
  const setupS = other.setupS - chosen.setupS;
  const visits = other.addedVisits - chosen.addedVisits;
  const totalS = idleS + setupS + other.visitCostS - chosen.visitCostS;
  const more = [
    ...(visits > 0 ? [`add ${visits} more ${visits === 1 ? 'visit' : 'visits'}`] : []),
    ...(setupS >= 60
      ? [`spend ${formatDuration(setupS)} more on pre-heat, start mesh and cooling`]
      : []),
  ];
  if (idleS <= -60 && more.length > 0) {
    return `it would idle ${formatDuration(-idleS)} less but ${more.join(' and ')}`;
  }
  if (totalS <= -60) {
    return `it would cost ${formatDuration(-totalS)} less in idle time, pre-heat and visits`;
  }
  if (idleS >= 60) more.unshift(`idle ${formatDuration(idleS)} more`);
  if (totalS >= 60) {
    return more.length > 0
      ? `it would ${more.join(' and ')}`
      : `it would cost ${formatDuration(totalS)} more in idle time, pre-heat and visits`;
  }
  if (totalS > 0) return 'it would cost less than a minute more';
  const tie = 'the cost is level to the minute';
  if (chosen.samePartInVisit !== other.samePartInVisit) {
    return `${tie}; the chosen plate ${chosen.samePartInVisit ? 'ends' : 'does not end'} a part another printer ends in the same visit`;
  }
  if (chosen.surplus !== other.surplus) {
    return `${tie}; the chosen plate makes ${chosen.surplus} parts no order needs, it makes ${other.surplus}`;
  }
  if (partsOf(chosen) !== partsOf(other)) {
    return `${tie}; the chosen plate gives the orders ${partsOf(chosen)} parts, it gives ${partsOf(other)}`;
  }
  return tie;
}

/**
 * The reasons behind one decision as English lines (spec 4.3.8, 11.2). The UI will build its own
 * translated text from the same structured decision; this is for logs, tests and the simulation.
 */
export function explain(
  decision: Decision,
  input: SchedulerInput,
  formatTime: (at: Date) => string,
): string[] {
  const printer = input.printers.find((p) => p.id === decision.printerId);
  const name = printer?.name ?? decision.printerId;
  const plate = (id: string) => input.plates.find((p) => p.id === id)?.name ?? id;
  const order = (id: string) => input.orders.find((o) => o.id === id)?.name ?? id;
  const stretchText = (s: BlockedStretch) => {
    const span =
      s.to === null
        ? `from ${formatTime(s.from)} until lifted`
        : `${formatTime(s.from)} to ${formatTime(s.to)}`;
    const notes = s.notes.filter((n) => n !== '');
    return `print block ${span}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
  };
  const skippedText = (skipped: { plateId: string; endsAt: Date }[]) =>
    skipped.map((s) => `${plate(s.plateId)} would end ${formatTime(s.endsAt)}`).join('; ');

  if (decision.kind === 'measure') {
    const why = decision.reason === 'forced' ? 'forced interval' : 'nothing to print';
    return [
      `${name}: measures its bed from ${formatTime(decision.at)} to ${formatTime(decision.endsAt)} (${why})`,
    ];
  }
  if (decision.kind === 'wait') {
    const awaits = decision.awaits;
    const reason =
      decision.reason === 'print_block'
        ? decision.stretch === undefined
          ? 'print block'
          : stretchText(decision.stretch)
        : awaits !== undefined
          ? `until ${formatTime(awaits.until)} for ${input.people[awaits.userId]?.name ?? awaits.userId} to say until when they stay`
          : (decision.text ?? WAIT_TEXT[decision.reason]);
    const lines = [`${name}: waits: ${reason}`];
    if (decision.cancelsPreheat) lines.push('pre-heat stopped; the reserved plate goes back');
    if (decision.skipped !== undefined && decision.skipped.length > 0)
      lines.push(`nothing ends in time: ${skippedText(decision.skipped)}`);
    return lines;
  }

  const risk = (atRisk: boolean) => (atRisk ? ', deadline at risk' : '');
  /** Another order the plate serves, with its own priority; at risk is known only when all are. */
  const served = (o: Option, orderId: string) => {
    const other = input.orders.find((candidate) => candidate.id === orderId);
    const queue = input.queues.find((candidate) => candidate.id === other?.queueId);
    const priority =
      other === undefined || queue === undefined
        ? ''
        : `, priority ${queue.priority}.${other.priority}`;
    return `${order(orderId)}${priority}${risk(o.onlyAtRisk)}`;
  };
  // Every order the plate serves, lead order first (scheduler spec 9.8).
  const label = (o: Option) =>
    `${plate(o.plateId)} (${[
      `${order(o.orderId)}, priority ${o.queuePriority}.${o.orderPriority}${risk(o.deadlineAtRisk)}`,
      ...o.allocation
        .filter((share) => share.orderId !== o.orderId)
        .map((share) => served(o, share.orderId)),
    ].join('; ')})`;
  const fate = (o: Option) =>
    o.clearAt === null
      ? `would end at ${formatTime(o.endsAt)}, after the last planned visit`
      : `would end at ${formatTime(o.endsAt)} and idle ${formatDuration(o.idleS)}`;

  const { chosen } = decision;
  const heldWarm =
    printer !== undefined &&
    chosen.printAt.getTime() > chosen.heatAt.getTime() + printer.preheatS * 1000;
  const lines = [
    `${name}: ${label(chosen)}, pre-heat at ${formatTime(chosen.heatAt)}${
      heldWarm ? `, print at ${formatTime(chosen.printAt)}` : ''
    }`,
  ];
  if (decision.rule === 'free_time')
    lines.push('someone on site has time: a hassle plate goes first');
  if (decision.farmPlan !== null) {
    const { plateId, visits, visitsBefore, savedS, until } = decision.farmPlan;
    const over = `for the farm as a whole over ${plate(plateId)}`;
    lines.push(
      visits < visitsBefore
        ? `chosen ${over}: ${visits} ${visits === 1 ? 'visit' : 'visits'} until ${formatTime(until)} instead of ${visitsBefore}`
        : savedS >= 60
          ? `chosen ${over}: the farm idles ${formatDuration(savedS)} less until ${formatTime(until)}`
          : `kept ${over}: no other plan saves enough to replace the reserved plates`,
    );
  }
  if (decision.rule === 'frozen')
    lines.push('plate frozen by a confirmation; a better plate is available');
  if (decision.cancelsPreheat) lines.push('the earlier pre-heat stops first');
  if (decision.measurementFirst !== null) {
    const { at, endsAt } = decision.measurementFirst;
    lines.push(`measured first, ${formatDuration((endsAt.getTime() - at.getTime()) / 1000)}`);
  }
  if (decision.measurementSkipped !== null)
    lines.push(`measurement skipped: ${MEASUREMENT_SKIPPED_TEXT[decision.measurementSkipped]}`);
  if (decision.confirmationReasons.includes('block'))
    lines.push('waits for a start confirmation after the print block');
  if (decision.confirmationReasons.includes('filament_unmapped'))
    lines.push('filament profile has no compatible filaments yet');
  if (decision.confirmationReasons.includes('pause_change'))
    lines.push('the plate has a filament change at a pause; a person confirms the start');
  if (decision.confirmationReasons.includes('spool_first'))
    lines.push('change the spool before the start and keep the rest as a stub');
  if (decision.stretch !== null && decision.skipped.length > 0) {
    lines.push(`left out for ${stretchText(decision.stretch)}: ${skippedText(decision.skipped)}`);
  }
  if (decision.replaces !== null) {
    const cause = decision.presenceChange;
    lines.push(
      `changed from ${plate(decision.replaces.plateId)}${
        cause === null
          ? ''
          : ` after a presence change: ${describePresenceChange(cause, input, formatTime)}`
      }`,
    );
  }
  let ending = `ends ${formatTime(chosen.endsAt)}`;
  if (chosen.runoutAt !== null) ending += `, spool runs out ~${formatTime(chosen.runoutAt)}`;
  ending +=
    chosen.clearAt === null
      ? ', after the last planned visit'
      : `, cleared ${formatTime(chosen.clearAt)} (idle ${formatDuration(chosen.idleS)})`;
  lines.push(ending);
  if (chosen.followUp !== null) {
    const next = chosen.followUp;
    lines.push(
      `then likely ${plate(next.plateId)} until ${formatTime(next.endsAt)} (idle ${formatDuration(next.idleS)})`,
    );
  }
  if (decision.powerWaitS > 0) {
    const source = input.powerSources.find((s) => s.id === printer?.power?.sourceId);
    lines.push(
      `waits ${formatDuration(decision.powerWaitS)} for a power slot in ${source?.name ?? 'its source'}`,
    );
  }
  for (const entry of decision.passedOver) {
    const other = entry.option;
    if (entry.reason === 'kept_reservation') {
      lines.push(
        `kept the reserved plate over ${label(other)}: it would save only ${formatDuration(entry.savedS)}, less than ${formatDuration(decision.minReplaceSavingS)}`,
      );
    } else if (entry.reason === 'runout_unattended') {
      const runout = other.runoutAt === null ? 'an unknown time' : formatTime(other.runoutAt);
      lines.push(
        `left out ${label(other)}: the spool would run out at ${runout} with nobody there`,
      );
    } else if (entry.reason === 'hassle_busy') {
      lines.push(`left out ${label(other)}: a hassle plate while nobody on site has time`);
    } else if (entry.reason === 'same_priority') {
      lines.push(`passed over ${label(other)}: ${levelReason(other, chosen)}`);
    } else if (entry.reason === 'swapped_out') {
      if (decision.rule === 'free_swap' && other.clearAt !== null) {
        lines.push(
          `skipped ${label(other)}: still cleared at ${formatTime(other.clearAt)} after this plate`,
        );
      } else {
        lines.push(
          `skipped ${label(other)}: ${fate(other)}; this choice saves ${formatDuration(entry.savedS)}`,
        );
      }
    } else if (entry.reason === 'lower_priority' && decision.rule === 'free_time') {
      if (!other.freeTime) lines.push(`kept free-time work over ${label(other)}`);
    } else if (entry.reason === 'lower_priority' && decision.rule === 'deadline') {
      lines.push(`kept deadline over ${label(other)}`);
    } else if (
      entry.reason === 'lower_priority' &&
      entry.savedS > 0 &&
      Number.isFinite(decision.thresholdS)
    ) {
      lines.push(
        `kept priority over ${label(other)}: it would save only ${formatDuration(entry.savedS)}, less than ${formatDuration(decision.thresholdS)}`,
      );
    }
  }
  return lines;
}
