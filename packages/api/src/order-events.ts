import { callSafely, type FarmHooks } from '@plastic-barrel/core';
import type { Touched } from '@plastic-barrel/db';

/**
 * Tells the `orderChanged` and `stockChanged` listeners what an order book transaction touched,
 * after it committed (plan R26).
 */
export async function announceTouched(
  hooks: FarmHooks,
  touched: Touched,
  onError: (error: unknown, tap: string) => void,
): Promise<void> {
  for (const orderId of touched.orderIds) {
    await callSafely(hooks.orderChanged, { orderId }, onError);
  }
  for (const partId of touched.partIds) {
    await callSafely(hooks.stockChanged, { partId }, onError);
  }
}
