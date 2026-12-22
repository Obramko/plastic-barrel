import type { PushSubscriptionKeys } from '@plastic-barrel/db';
import { sendNotification, WebPushError } from 'web-push';
import type { PushKeyPair } from './keys.ts';

/**
 * Who to write to about the sender, as VAPID asks: the project's page. The farm's own address and
 * people's emails stay on the farm.
 */
const CONTACT = 'https://github.com/Obramko/plastic-barrel';
const TIMEOUT_MS = 10_000;

export interface PushOptions {
  /** How long the push service keeps the message for a device that is away, in seconds. */
  ttlS: number;
  /** `high` wakes a sleeping phone at once. */
  urgency: 'normal' | 'high';
  /**
   * A message the service still holds with the same topic is replaced by this one; at most 32
   * URL-safe characters.
   */
  topic?: string;
}

/**
 * How a send ended: `sent`, the service took it; `gone`, the browser has no such subscription any
 * more; `refused`, it will not take this message however often it is tried; `failed`, it may take
 * it later.
 */
export type PushResult = 'sent' | 'gone' | 'refused' | 'failed';

/** Sends one encrypted message to one browser. Tests hand in their own, as none calls a service. */
export type PushSend = (
  keys: PushKeyPair,
  device: PushSubscriptionKeys,
  payload: string,
  options: PushOptions,
) => Promise<PushResult>;

export const sendPush: PushSend = async (keys, device, payload, options) => {
  try {
    await sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      {
        vapidDetails: { subject: CONTACT, ...keys },
        TTL: options.ttlS,
        urgency: options.urgency,
        timeout: TIMEOUT_MS,
        ...(options.topic === undefined ? {} : { topic: options.topic }),
      },
    );
    return 'sent';
  } catch (error) {
    return error instanceof WebPushError ? resultOf(error.statusCode) : 'failed';
  }
};

/** What a push service's answer other than success means (RFC 8030, 5 and 7.3). */
export function resultOf(status: number): PushResult {
  if (status === 404 || status === 410) return 'gone';
  if (status === 429 || status >= 500) return 'failed';
  return 'refused';
}
