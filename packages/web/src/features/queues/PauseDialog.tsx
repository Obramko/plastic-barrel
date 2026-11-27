import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import type { PauseKind } from './pauses.ts';

/** "18", "18.30" or "18:30" as "18:30"; null for anything else. */
export function clockTime(text: string): string | null {
  const match = /^(\d{1,2})(?:[.:](\d{2}))?$/.exec(text.trim());
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * Pauses a queue, a row, a part or a product (rethink spec 11.7): until someone resumes it, or
 * until a day and a time in the farm's zone, as for parts the stock does not need for a while.
 */
export function PauseDialog({
  kind,
  targetId,
  title,
  what,
  onClose,
}: {
  kind: PauseKind;
  targetId: string;
  title: string;
  /** What stops, in a sentence: "Every row of the farm that makes Wand handle stops." */
  what: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const now = useNow();
  const tomorrow = dates.day(new Date(now.getTime() + 86_400_000));
  const [ends, setEnds] = useState<'resume' | 'until'>('resume');
  const [day, setDay] = useState(tomorrow);
  const [time, setTime] = useState('08:00');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const at = clockTime(time);
  const until = ends === 'until' && at !== null && day !== '' ? dates.instant(day, at) : null;
  const late = until !== null && until.getTime() <= now.getTime();

  async function save(): Promise<void> {
    setError(null);
    setPending(true);
    const { error: failure } = await api.PUT('/api/pauses/{kind}/{id}', {
      params: { path: { kind, id: targetId } },
      body: { until: until?.toISOString() ?? null },
    });
    setPending(false);
    await queryClient.invalidateQueries({ queryKey: ['queues'] });
    if (failure !== undefined) {
      setError(errorMessage(failure) ?? t`It was not paused.`);
      return;
    }
    onClose();
  }

  return (
    <Modal title={title} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 max-w-prose">{what}</p>
      <ChoiceCards
        label={t`The pause ends`}
        value={ends}
        onChange={setEnds}
        options={[
          {
            id: 'resume',
            label: t`When someone resumes it`,
            description: t`Nothing starts until then.`,
          },
          { id: 'until', label: t`At a set time`, description: t`It lifts by itself then.` },
        ]}
      />
      {ends === 'until' && (
        <div className="grid gap-4 desk:grid-cols-2">
          <TextField label={t`Day`} type="date" value={day} onChange={setDay} isRequired />
          <ClockTimeField label={t`Time`} value={time} onChange={setTime} isRequired />
        </div>
      )}
      {late && <Alert tone="error">{t`The pause has to end later than now.`}</Alert>}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse gap-2 border-rule border-t pt-4 desk:flex-row desk:justify-end">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={ends === 'until' && (until === null || late)}
          onPress={() => void save()}
        >
          <Trans>Pause</Trans>
        </Button>
      </div>
    </Modal>
  );
}
