import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { readClockTime } from '../../app/clockTime.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';

/** What the dialog saves: the times read as "HH:MM", `latest` empty for none. */
export interface DayHours {
  userId: string;
  from: string;
  to: string;
  latest: string;
}

export interface HoursDialogProps {
  title: string;
  isOpen: boolean;
  /** People to pick from ("Add a person on this day"); without it the person is known. */
  people?: Array<{ userId: string; username: string }>;
  /** Offers "Maybe until": people have a flexible end, the staffed hours do not. */
  flexible: boolean;
  initial?: { from: string; to: string; latest?: string };
  pending: boolean;
  error: string | null;
  onSave: (hours: DayHours) => void;
  onClose: () => void;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Hours on one date (presence calendar spec 9.4): From, Until and, for a person, Maybe until. Until
 * at or before From ends the next day, as in the week editor.
 */
export function HoursDialog({
  title,
  isOpen,
  people,
  flexible,
  initial,
  pending,
  error,
  onSave,
  onClose,
}: HoursDialogProps) {
  const { t } = useLingui();
  const [userId, setUserId] = useState('');
  const [from, setFrom] = useState(initial?.from ?? '');
  const [to, setTo] = useState(initial?.to ?? '');
  const [latest, setLatest] = useState(initial?.latest ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  function save() {
    const start = readClockTime(from);
    const end = readClockTime(to);
    const maybe = latest.trim() === '' ? '' : readClockTime(latest);
    if (people !== undefined && userId === '') {
      setProblem(t`Choose a person.`);
      return;
    }
    if (start === null || end === null || maybe === null || from === '' || to === '') {
      setProblem(t`Give the times as hours and minutes, such as 9 or 18.30.`);
      return;
    }
    if (maybe !== '') {
      const unroll = (hhmm: string) => (hhmm <= start ? minutes(hhmm) + 1440 : minutes(hhmm));
      if (unroll(maybe) <= unroll(end)) {
        setProblem(t`Maybe until must come after Until.`);
        return;
      }
    }
    setProblem(null);
    onSave({ userId, from: start, to: end, latest: maybe });
  }

  return (
    <Modal title={title} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {people !== undefined && (
          <Select
            label={t`Person`}
            layout="stacked"
            value={userId}
            onChange={setUserId}
            options={[
              { id: '', label: t`Choose a person` },
              ...people.map((one) => ({ id: one.userId, label: one.username })),
            ]}
          />
        )}
        <div className={`grid gap-3 ${flexible ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <ClockTimeField label={t`From`} labelSize="small" value={from} onChange={setFrom} />
          <ClockTimeField label={t`Until`} labelSize="small" value={to} onChange={setTo} />
          {flexible && (
            <ClockTimeField
              label={t`Maybe until`}
              labelSize="small"
              value={latest}
              onChange={setLatest}
            />
          )}
        </div>
        <p className="m-0 text-meta text-muted">
          <Trans>This day only; the week stays as it is.</Trans>
        </p>
        {(problem ?? error) !== null && <Alert tone="error">{problem ?? error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" type="submit" isPending={pending}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
