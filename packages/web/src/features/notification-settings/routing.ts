import {
  CHAT_CHANNELS,
  CHAT_KINDS,
  type ChatChannel,
  type Delivery,
  formatKindOverrides,
  parseKindOverrides,
} from '@plastic-barrel/core';

/** The delivery a `notifyKinds` text sets for one kind in one channel; null where the shelf decides. */
export function kindCell(text: string, kind: string, channel: ChatChannel): Delivery | null {
  const found = (parseKindOverrides(text) ?? []).find(
    (entry) => entry.kind === kind && entry.channel === channel,
  );
  return found?.delivery ?? null;
}

const KIND_ORDER = CHAT_KINDS.map((entry) => entry.kind as string);

/**
 * A `notifyKinds` text with one cell set, or given back to its shelf with null. The entries keep the
 * order of the kinds and the channels, so the same choices always give the same text.
 */
export function withKindCell(
  text: string,
  kind: string,
  channel: ChatChannel,
  delivery: Delivery | null,
): string {
  const rest = (parseKindOverrides(text) ?? []).filter(
    (entry) => !(entry.kind === kind && entry.channel === channel),
  );
  const all = delivery === null ? rest : [...rest, { kind, channel, delivery }];
  const rank = (entry: { kind: string; channel: ChatChannel }) =>
    KIND_ORDER.indexOf(entry.kind) * CHAT_CHANNELS.length + CHAT_CHANNELS.indexOf(entry.channel);
  return formatKindOverrides([...all].sort((a, b) => rank(a) - rank(b)));
}
