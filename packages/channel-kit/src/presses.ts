import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import {
  type Answer,
  AUTO_DATA,
  CLEAR_DATA,
  type ClearAction,
  clearRefusal,
  controlRefusal,
  type Done,
  OUTCOMES,
  SPOOL_DATA,
  SPOOL_KEPT_DATA,
  type StepperPart,
  type StepperRun,
  SWITCH_OFF_DATA,
  spoolRefusal,
  stepperParts,
  WHAT,
} from './controls.ts';
import { type ChannelLink, pressParams } from './links.ts';
import { text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * A press of a button under a notification that acts at once: a clear of a run, the rejects of
 * a run with the count of each part, or "Spool replaced", "No" to "Spool replaced?", "Switch off"
 * and "Back to auto" for a printer.
 */
export type ControlPress =
  | { kind: 'clear'; action: Exclude<ClearAction, 'x'>; runId: string }
  | { kind: 'rejects'; runId: string; rejects: Record<string, number> }
  | { kind: 'spool' | 'spool_kept' | 'switch_off' | 'auto'; printerId: string };

/** The press a button's data stands for, or null for data that opens something or is not a control's. */
export function controlPressOf(data: string): ControlPress | null {
  const clear = CLEAR_DATA.exec(data);
  if (clear !== null) {
    const action = clear[1] as ClearAction;
    return action === 'x' ? null : { kind: 'clear', action, runId: clear[2] as string };
  }
  for (const [pattern, kind] of [
    [SPOOL_DATA, 'spool'],
    [SPOOL_KEPT_DATA, 'spool_kept'],
    [SWITCH_OFF_DATA, 'switch_off'],
    [AUTO_DATA, 'auto'],
  ] as const) {
    const match = pattern.exec(data);
    if (match !== null) return { kind, printerId: match[1] as string };
  }
  return null;
}

/** How a press went: what to tell the person who pressed and, when it went through, what to note. */
export interface PressResult {
  ok: boolean;
  /** A short answer for the person who pressed, in their language. */
  notice: string;
  /** The run or printer the buttons named, and the note their line gets; set when `ok`. */
  done?: { id: string; done: Done };
}

/**
 * Makes the core do what a pressed button says, for the person who pressed (`sender`, the chat
 * itself in a private chat): the same routes in every channel (spec M2c 7, main design 4.5.16).
 * Their permissions are checked by the core; a refusal comes back as the notice.
 */
export async function pressControl(
  client: Client,
  channel: string,
  chat: ChannelLink,
  sender: ChannelLink,
  press: ControlPress,
  onError?: (error: unknown) => void,
): Promise<PressResult> {
  const texts = text(sender.language);
  const call = async (request: () => Promise<Answer>): Promise<Answer> => {
    try {
      return await request();
    } catch (error) {
      // plastic-barrel cannot be reached; the person still gets an answer, not a spinner.
      onError?.(error);
      return { ok: false, status: 0, code: undefined };
    }
  };
  const who = sender.username;
  switch (press.kind) {
    case 'clear': {
      let started = false;
      const answer = await call(async () => {
        const { data, response, error } = await client.POST(
          '/api/channel-links/{channel}/{address}/runs/{runId}/clear',
          {
            params: pressParams(channel, chat, sender, { runId: press.runId }),
            body: { outcome: OUTCOMES[press.action] },
          },
        );
        started = data?.repeat?.started === true;
        return { ok: response.ok, status: response.status, code: error?.code };
      });
      if (!answer.ok) {
        return { ok: false, notice: clearRefusal(texts, press.action, answer, sender) };
      }
      const notice = {
        c: texts.clearedAnswer,
        r: started ? texts.clearedRepeatAnswer : texts.repeatNotStartedAnswer,
        all: texts.allRejectedAnswer,
        some: texts.someRejectedAnswer,
      }[press.action];
      return {
        ok: true,
        notice,
        done: { id: press.runId, done: { what: WHAT[press.action], who } },
      };
    }
    case 'rejects': {
      if (!sender.permissions.includes('prints.reject')) {
        return { ok: false, notice: texts.cannotReject };
      }
      const count = Object.values(press.rejects).reduce((sum, value) => sum + value, 0);
      const answer = await call(async () => {
        const { response, error } = await client.POST(
          '/api/channel-links/{channel}/{address}/runs/{runId}/clear',
          {
            params: pressParams(channel, chat, sender, { runId: press.runId }),
            body: { outcome: 'rejects', rejects: press.rejects },
          },
        );
        return { ok: response.ok, status: response.status, code: error?.code };
      });
      if (!answer.ok) return { ok: false, notice: clearRefusal(texts, 'done', answer, sender) };
      return {
        ok: true,
        notice: texts.rejectsAnswer(count),
        done: { id: press.runId, done: { what: 'rejects', who, count } },
      };
    }
    case 'spool':
    case 'spool_kept': {
      const kept = press.kind === 'spool_kept';
      const answer = await call(async () => {
        const params = pressParams(channel, chat, sender, { printerId: press.printerId });
        const { response, error } = kept
          ? await client.POST(
              '/api/channel-links/{channel}/{address}/printers/{printerId}/spool-kept',
              { params },
            )
          : await client.POST(
              '/api/channel-links/{channel}/{address}/printers/{printerId}/spool-replaced',
              { params },
            );
        return { ok: response.ok, status: response.status, code: error?.code };
      });
      if (!answer.ok) {
        return {
          ok: false,
          notice:
            kept && answer.code === 'no_spool_question'
              ? texts.noSpoolQuestion
              : spoolRefusal(texts, answer),
        };
      }
      return {
        ok: true,
        notice: kept ? texts.spoolKeptAnswer : texts.spoolReplacedAnswer,
        done: { id: press.printerId, done: { what: kept ? 'spool_kept' : 'spool', who } },
      };
    }
    case 'switch_off':
    case 'auto': {
      const off = press.kind === 'switch_off';
      const answer = await call(async () => {
        const params = pressParams(channel, chat, sender, { printerId: press.printerId });
        const { response, error } = off
          ? await client.POST(
              '/api/channel-links/{channel}/{address}/printers/{printerId}/switch-off',
              { params },
            )
          : await client.PUT('/api/channel-links/{channel}/{address}/printers/{printerId}/mode', {
              params,
              body: { mode: 'auto' },
            });
        return { ok: response.ok, status: response.status, code: error?.code };
      });
      if (!answer.ok) return { ok: false, notice: controlRefusal(texts, answer) };
      return {
        ok: true,
        notice: off ? texts.switchedOffAnswer : texts.backToAutoAnswer,
        done: { id: press.printerId, done: { what: off ? 'switched_off' : 'auto', who } },
      };
    }
  }
}

/**
 * The parts of a run whose rejects a person may count, for "Rejects…": from the run's own numbers
 * (parts, what the plate made, what the printer skipped), named in the chat's language. A notice
 * for the person who pressed instead when the run cannot be read or no longer waits for a clear.
 */
export async function rejectableParts(
  client: Client,
  runId: string,
  chat: ChannelLink,
  sender: ChannelLink,
  onError?: (error: unknown) => void,
): Promise<{ parts: StepperPart[] } | { notice: string }> {
  const texts = text(sender.language);
  // The parts list names the parts of a run that has no allocation lines, as in the web dialog.
  const partNames = new Map<string, string>();
  try {
    const { data } = await client.GET('/api/parts');
    for (const part of data ?? []) partNames.set(part.id, part.name);
  } catch (error) {
    onError?.(error);
  }
  let run: StepperRun | null = null;
  let settled = false;
  let answer: Answer;
  try {
    const { data, response, error } = await client.GET('/api/print-runs/{id}', {
      params: { path: { id: runId } },
    });
    if (data !== undefined) {
      run = data;
      settled = data.settledAt !== null || data.state !== 'ended';
    }
    answer = { ok: response.ok, status: response.status, code: error?.code };
  } catch (error) {
    onError?.(error);
    answer = { ok: false, status: 0, code: undefined };
  }
  if (!answer.ok || run === null) return { notice: clearRefusal(texts, 'x', answer, sender) };
  if (settled) return { notice: texts.alreadyCleared };
  return { parts: stepperParts(run, partNames, text(chat.language).aPart) };
}
