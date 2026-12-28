import {
  type DecideInput,
  type Queue,
  type QueueRow,
  type WaitingPlate,
  waitingPlates,
} from '@plastic-barrel/core';
import type { OrderWithNeeds } from '@plastic-barrel/db';
import type { confirmDetails } from './player-check.ts';
import type { PlayerSnapshot } from './player-input.ts';

/** A filament profile that keeps a plate waiting, and what is on the printers it could print on. */
export interface WaitingProfile {
  id: string;
  name: string;
  /** Whether it is linked to no filament at all, or to others than the loaded one. */
  why: 'filament_unmapped' | 'filament_not_linked';
  /** For `filament_not_linked`: the filaments on the printers, each once; null for one unknown. */
  loaded: Array<string | null>;
}

/** A plate that waits for a person to settle its filament, with the names a screen needs. */
export interface NamedWaitingPlate {
  queue: Queue;
  row: QueueRow;
  plate: { id: string; name: string };
  /** The order it prints for, with its nearest date that is not covered yet; null for none. */
  order: { id: string; name: string; deadline: Date | null } | null;
  profiles: WaitingProfile[];
  printers: Array<{ id: string; name: string }>;
}

type WaitingOrder = Pick<OrderWithNeeds, 'id' | 'name' | 'dates'>;

export interface WaitingPlatesDeps {
  snapshot(): Promise<Pick<PlayerSnapshot, 'input' | 'auto'>>;
  orders(): Promise<readonly WaitingOrder[]>;
  /** Whether auto starts are on for the printer: nothing waits on one a person starts by hand. */
  inAuto(printerId: string): boolean;
  details: ReturnType<typeof confirmDetails>;
}

/** The order as a waiting plate names it, with the nearest date that is not covered yet. */
function orderOf(order: WaitingOrder): NonNullable<NamedWaitingPlate['order']> {
  const next = order.dates.find((date) => !date.covered && date.deadline !== null);
  return { id: order.id, name: order.name, deadline: next?.deadline ?? null };
}

/** The filament profiles that keep the plate waiting, over all the printers it could print on. */
async function profilesOf(
  plate: WaitingPlate,
  details: WaitingPlatesDeps['details'],
): Promise<WaitingProfile[]> {
  const profiles = new Map<string, WaitingProfile>();
  for (const { printerId, reasons } of plate.printers) {
    const { unmappedSlots, notLinkedSlots } = await details({
      printerId,
      versionId: plate.versionId,
      awaitsConfirmation: reasons,
    });
    for (const { filamentProfileId: id, filamentProfileName: name } of unmappedSlots) {
      profiles.set(id, { id, name, why: 'filament_unmapped', loaded: [] });
    }
    for (const { filamentProfileId: id, filamentProfileName, filamentName } of notLinkedSlots) {
      const profile = profiles.get(id) ?? {
        id,
        name: filamentProfileName,
        why: 'filament_not_linked' as const,
        loaded: [],
      };
      if (!profile.loaded.includes(filamentName)) profile.loaded.push(filamentName);
      profiles.set(id, profile);
    }
  }
  return [...profiles.values()];
}

/**
 * The plates in the queues that print nowhere until a person settles their filament (rethink spec
 * 6.5b), the most urgent first: by the date their order needs them, then in the order of the queues.
 */
export async function namedWaitingPlates(deps: WaitingPlatesDeps): Promise<NamedWaitingPlate[]> {
  const [{ input, auto }, listed] = await Promise.all([deps.snapshot(), deps.orders()]);
  const orders = new Map(listed.map((order) => [order.id, order]));
  const found = waitingPlates(
    auto.filter((printer) => deps.inAuto(printer.id)),
    input,
  );
  const named: NamedWaitingPlate[] = [];
  for (const plate of found) {
    const queue = input.queues.get(plate.queueId);
    const row = queue?.rows.find((one) => one.id === plate.rowId);
    if (queue === undefined || row === undefined) continue;
    const order = row.orderId === null ? undefined : orders.get(row.orderId);
    named.push({
      queue,
      row,
      plate: { id: plate.plateId, name: nameOfPlate(input, plate.plateId) },
      order: order === undefined ? null : orderOf(order),
      profiles: await profilesOf(plate, deps.details),
      printers: plate.printers.map(({ printerId: id }) => ({
        id,
        name: input.printerNames.get(id) ?? id,
      })),
    });
  }
  const due = (one: NamedWaitingPlate) =>
    one.order?.deadline?.getTime() ?? Number.POSITIVE_INFINITY;
  return named.sort((a, b) => (due(a) === due(b) ? 0 : due(a) - due(b)));
}

function nameOfPlate(input: DecideInput, plateId: string): string {
  return input.plates.get(plateId)?.name ?? plateId;
}
