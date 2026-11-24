import { callSafely, type FarmHooks, QueueRuleError } from '@plastic-barrel/core';
import type { OrderRepository, PrintRunRepository, QueueRepository } from '@plastic-barrel/db';

const TAP = 'run-progress';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Keeps orders and rows up with their runs (scheduler rethink spec 8.2, 9.2): when a run changes its
 * state or its rejects, the orders its lines print for settle (done when every part is made, active
 * again when a reject took one back) and tell their pages, and the queue of its row tells its page.
 * Progress of an upload changes nothing here.
 */
export function followRunProgress(deps: {
  hooks: FarmHooks;
  runs: Pick<PrintRunRepository, 'credits'>;
  orders: Pick<OrderRepository, 'settleFor'>;
  queues: Pick<QueueRepository, 'row'>;
  farm: { view(id: string): { state: string } | null };
  onHookError: (error: unknown, tap: string) => void;
}): void {
  const { hooks, onHookError } = deps;
  hooks.runChanged.tapPromise(TAP, async ({ runId, printerId, upload }) => {
    // A change that names no stored run, such as a nudge to read a printer's state again, moves
    // no order. While the printer prints, the counts only move at the run's start, which the start
    // announces itself; the counting waits for the end, a clear or a change of rejects.
    if (upload !== undefined || !UUID.test(runId)) return;
    const state = printerId === null ? undefined : deps.farm.view(printerId)?.state;
    if (state === 'printing' || state === 'paused' || state === 'heating') return;
    await follow(runId);
  });

  // What a run credits is fixed when it starts; most runs credit nothing, and are looked up once.
  const creditsNothing = new Set<string>();

  async function follow(runId: string): Promise<void> {
    if (creditsNothing.has(runId)) return;
    const credits = await deps.runs.credits(runId);
    if (credits === null) return;
    if (credits.orderIds.length === 0 && credits.rowId === null) {
      if (creditsNothing.size > 10_000) creditsNothing.clear();
      creditsNothing.add(runId);
      return;
    }
    if (credits.orderIds.length > 0) {
      await deps.orders.settleFor(credits.orderIds);
      for (const orderId of credits.orderIds) {
        await callSafely(hooks.orderChanged, { orderId }, onHookError);
      }
    }
    if (credits.rowId !== null) {
      try {
        const row = await deps.queues.row(credits.rowId);
        await callSafely(hooks.queueChanged, { queueId: row.queueId }, onHookError);
      } catch (error) {
        // A row removed while its run printed: the run still counts for its order.
        if (!(error instanceof QueueRuleError)) throw error;
      }
    }
  }
}
