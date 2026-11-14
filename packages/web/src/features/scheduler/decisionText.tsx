import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { can, useMe } from '../../app/session.ts';
import { useTimeText } from '../farm/time.ts';
import { ordersQuery } from '../production/queries.ts';
import type { Candidate, StartDecision, Stretch, Wait } from './queries.ts';

/** "45 min", "1 h 30 min", and "15 h" for whole hours. */
export function useSpan(): (seconds: number) => string {
  const time = useTimeText();
  return (seconds) =>
    seconds >= 3600 && Math.round(seconds / 60) % 60 === 0
      ? time.rough(seconds)
      : time.duration(seconds);
}

/** "03:25", or "Tue 03:25" when it is most of a day away. */
export function useAt(): (at: string) => string {
  const time = useTimeText();
  const now = useNow();
  return (at) => time.clock(new Date(at), now);
}

/** A plate's name, or what to call one that left the catalog since the decision. */
export function usePlateName(): (name: string | null) => string {
  const { t } = useLingui();
  return (name) => name ?? t`A removed plate`;
}

/** The names of orders, for a person who may see them; null for the others and while loading. */
function useOrderNames(): (orderId: string) => string | null {
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && can(me, 'orders.view');
  const orders = useQuery({ ...ordersQuery(api), enabled: allowed }).data;
  return (orderId) => orders?.find((order) => order.id === orderId)?.name ?? null;
}

/**
 * The orders a plate serves: "Laser mice, priority 2.1, deadline at risk; Cat wands", the lead order
 * with its priority first.
 */
export function useServedText(): (plate: Candidate) => string {
  const { t } = useLingui();
  const orderName = useOrderNames();
  return (plate) => {
    const priority = `${plate.queuePriority}.${plate.orderPriority}`;
    const name = orderName(plate.orderId);
    const lead =
      name === null
        ? plate.deadlineAtRisk
          ? t`An order, priority ${priority}, deadline at risk`
          : t`An order, priority ${priority}`
        : plate.deadlineAtRisk
          ? t`${name}, priority ${priority}, deadline at risk`
          : t`${name}, priority ${priority}`;
    const others = plate.allocation
      .filter((share) => share.orderId !== plate.orderId)
      .map((share) => orderName(share.orderId) ?? t`another order`);
    return [lead, ...others].join('; ');
  };
}

/** The name of the lead order of a plate, or null when the person may not see it. */
export function useLeadOrderName(): (plate: Candidate) => string | null {
  const orderName = useOrderNames();
  return (plate) => orderName(plate.orderId);
}

/** "print block 01:00–07:00 (Night)", or "print block from 01:00" without an end. */
export function useStretchText(): (stretch: Stretch | null) => string {
  const { t } = useLingui();
  const at = useAt();
  return (stretch) => {
    if (stretch === null) return t`print block`;
    const from = at(stretch.from);
    const span = stretch.to === null ? t`from ${from}` : `${from}–${at(stretch.to)}`;
    const notes = stretch.notes.filter((note) => note !== '').join('; ');
    return notes === '' ? t`print block ${span}` : t`print block ${span} (${notes})`;
  };
}

/** Why a ready printer gets no plate, in words. */
export function useWaitText(): (wait: Wait) => string {
  const { t } = useLingui();
  const stretchText = useStretchText();
  return (wait) => {
    switch (wait.reason) {
      case 'no_queue':
        return t`no queue serves this printer`;
      case 'no_filament':
        return t`no filament loaded`;
      case 'no_matching_plate':
        return t`no plate matches its tags, loaded filament and queues`;
      case 'no_matching_colour':
        return t`no loaded filament matches the orders’ colours`;
      case 'starts_by_hand_only':
        return t`the plates that would serve start by hand only`;
      case 'no_demand':
        return t`no open order needs a plate`;
      case 'over_power_capacity':
        return t`its start draws more than its power source can take`;
      case 'print_block':
        return stretchText(wait.stretch);
      case 'guard_vetoed':
        return t`a guard refused every plate`;
      case 'cancelled_by_person':
        return t`someone skipped its next plate`;
      case 'start_failed':
        return t`its last start failed`;
      case 'better_plate_available':
        return t`a better plate is available`;
      default:
        return wait.reason;
    }
  };
}

/** Why a ready printer gets no plate in two or three words, for a farm tile: "filament colour". */
export function useWaitShort(): (wait: Wait) => string {
  const { t } = useLingui();
  return (wait) => {
    switch (wait.reason) {
      case 'no_queue':
        return t({ message: 'no queue', context: 'why a printer waits, short' });
      case 'no_filament':
        return t({ message: 'no filament', context: 'why a printer waits, short' });
      case 'no_matching_plate':
        return t({ message: 'no plate fits', context: 'why a printer waits, short' });
      case 'no_matching_colour':
        return t({ message: 'filament colour', context: 'why a printer waits, short' });
      case 'starts_by_hand_only':
        return t({ message: 'start by hand', context: 'why a printer waits, short' });
      case 'no_demand':
        return t({ message: 'no orders', context: 'why a printer waits, short' });
      case 'over_power_capacity':
        return t({ message: 'power limit', context: 'why a printer waits, short' });
      case 'print_block':
        return t({ message: 'print block', context: 'why a printer waits, short' });
      case 'guard_vetoed':
        return t({ message: 'a guard refused', context: 'why a printer waits, short' });
      case 'cancelled_by_person':
        return t({ message: 'plate skipped', context: 'why a printer waits, short' });
      case 'start_failed':
        return t({ message: 'start failed', context: 'why a printer waits, short' });
      case 'better_plate_available':
        return t({ message: 'a better plate', context: 'why a printer waits, short' });
      default:
        return wait.reason;
    }
  };
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-meta text-muted">{label}</span>
      <span className="mono">{children}</span>
    </div>
  );
}

/**
 * When a plate would pre-heat, end and be cleared, and how long the printer would stand idle; only
 * the end and the clear with `short`, for a plate that is likely rather than decided.
 */
export function Forecast({ plate, short = false }: { plate: Candidate; short?: boolean }) {
  const { t } = useLingui();
  const at = useAt();
  const span = useSpan();
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-3">
      {!short && (
        <Fact label={t({ message: 'Pre-heat', context: 'a plate forecast' })}>
          {at(plate.heatAt)}
        </Fact>
      )}
      <Fact label={t({ message: 'Ends', context: 'a plate forecast' })}>{at(plate.endsAt)}</Fact>
      <Fact label={t({ message: 'Cleared', context: 'a plate forecast' })}>
        {plate.clearAt === null ? t`after the last visit` : at(plate.clearAt)}
      </Fact>
      {!short && (
        <Fact label={t({ message: 'Idle', context: 'a plate forecast' })}>{span(plate.idleS)}</Fact>
      )}
    </div>
  );
}

/** Why a start waits for a person, one line for each reason. */
export function useConfirmationLines(): (start: StartDecision) => string[] {
  const { t } = useLingui();
  return (start) =>
    start.confirmationReasons.map((reason) => {
      switch (reason) {
        case 'block':
          return t`After a print block, a person confirms the start.`;
        case 'filament_unmapped':
          return t`The filament profile has no compatible filaments yet; a person confirms the spool.`;
        case 'pause_change':
          return t`The plate has a filament change at a pause; someone has to be there.`;
        case 'spool_first':
          return t`Change the spool before the start and keep the rest as a stub.`;
      }
      return reason;
    });
}

/** Why a start waits for a person in a few words, for a row of "Needs you": "after a print block". */
export function useConfirmationShort(): (start: StartDecision) => string {
  const { t } = useLingui();
  return (start) =>
    start.confirmationReasons
      .map((reason) => {
        switch (reason) {
          case 'block': {
            const notes = (start.stretch?.notes ?? []).filter((note) => note !== '').join('; ');
            return notes === '' ? t`after a print block` : t`after a print block (${notes})`;
          }
          case 'filament_unmapped':
            return t`spool to confirm`;
          case 'pause_change':
            return t`filament change at a pause`;
          case 'spool_first':
            return t`change the spool first`;
        }
        return reason;
      })
      .join(', ');
}
