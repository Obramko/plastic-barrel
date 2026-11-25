import { Hourglass } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { zonedInstant } from '../../app/dates.ts';
import { VISIT_KEY } from '../../app/printers.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { addDays, localDay } from './days.ts';

export const SHIFT_END_KEY = ['presence', 'shift-end'] as const;

type Answer = { answer: 'time'; until: string } | { answer: 'unknown' } | { answer: 'stop_today' };

/** "21:30" in the location's zone. */
function clock(at: string | Date, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(typeof at === 'string' ? Date.parse(at) : at);
}

export interface ShiftEndQuestionProps {
  locationId: string;
  /** Opens a dialog for another time; `say` answers with the "HH:MM" typed there. */
  onOtherTime: (say: (time: string) => Promise<boolean>) => void;
}

/**
 * The question until when you stay today (shift-end spec 8.1): shown without a sound while your
 * shift has a flexible end the farm does not know yet, with the times worth staying until, another
 * time, "Don't know yet" and "Don't ask today". While printers wait for the answer it says which
 * and until when. An answer here closes the question in the chat too. After you cleared a plate
 * outside your presence it asks "Are you at the farm? Until when?" instead (shift-end spec 9); the
 * quick change "Leaving now" beside it already says you leave, so the card keeps "Don't ask today".
 */
export function ShiftEndQuestion({ locationId, onOtherTime }: ShiftEndQuestionProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useNow(60_000);
  const questions = useQuery({
    queryKey: SHIFT_END_KEY,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data } = await api.GET('/api/presence/shift-end');
      return data?.questions ?? [];
    },
  });
  const question = (questions.data ?? []).find((one) => one.location.id === locationId);
  if (question === undefined) return null;
  const zone = question.timeZone;

  async function answer(body: Answer, key: string): Promise<boolean> {
    setProblem(null);
    setPending(key);
    try {
      const { error, response } = await api.POST('/api/presence/shift-end/answer', {
        body: { locationId, ...body },
      });
      if (!response.ok) {
        setProblem(errorMessage(error) ?? t`The server did not take the answer.`);
        return false;
      }
      await Promise.all(
        [SHIFT_END_KEY, ['presence', locationId], VISIT_FORECAST_KEY, VISIT_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      return true;
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(null);
    }
  }

  const offShift = question.kind === 'off_shift';
  const waiting = question.waiting.map((printer) => printer.name).join(', ');
  const waitsUntil = question.waitsUntil === null ? '' : clock(question.waitsUntil, zone);
  return (
    <div className="flex flex-col gap-2 border-rule border-y py-3">
      <p className="m-0 font-medium">
        {offShift ? (
          <Trans>Are you at the farm? Until when?</Trans>
        ) : (
          <Trans>Until when are you staying today?</Trans>
        )}
      </p>
      {question.waitsUntil !== null && question.waiting.length > 0 && (
        <p className="m-0 inline-flex items-center gap-1.5 text-meta text-muted">
          <Hourglass size={14} aria-hidden="true" className="text-pause" />
          <Trans>
            Waiting for your answer until {waitsUntil}: {waiting}
          </Trans>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {question.choices.map((choice) => {
          const time = clock(choice.until, zone);
          const names = choice.printers.map((printer) => printer.name).join(', ');
          return (
            <Button
              key={choice.until}
              variant="plain"
              className="mono"
              aria-label={names === '' ? t`Until ${time}` : t`Until ${time}, clears ${names}`}
              isPending={pending === choice.until}
              onPress={() => void answer({ answer: 'time', until: choice.until }, choice.until)}
            >
              {time}
            </Button>
          );
        })}
        <Button
          variant="quiet"
          onPress={() =>
            onOtherTime((time) => {
              const today = localDay(now, zone);
              const day = time > clock(now, zone) ? today : addDays(today, 1);
              return answer(
                { answer: 'time', until: zonedInstant(day, time, zone).toISOString() },
                'other',
              );
            })
          }
        >
          <Trans>Other time…</Trans>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="quiet"
          isPending={pending === 'unknown'}
          onPress={() => void answer({ answer: 'unknown' }, 'unknown')}
        >
          <Trans>Don’t know yet</Trans>
        </Button>
        <Button
          variant="quiet"
          isPending={pending === 'stop_today'}
          onPress={() => void answer({ answer: 'stop_today' }, 'stop_today')}
        >
          <Trans>Don’t ask today</Trans>
        </Button>
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
    </div>
  );
}
