import { PauseOutline, PlayOutline } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { type ClearingHold, errorMessage, type HoldBody, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { dayAfter, useDates } from '../../app/dates.ts';
import { HOLD_KEY } from '../../app/hold.ts';
import { NOTIFICATIONS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { TextField } from '../../ui/TextField.tsx';

/** As the server allows. */
const NOTE_MAX = 200;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

type Ends = 'by_hand' | 'at_time';

/** After the server took a change: the hold, the visit it changes and the announcement. */
function useHoldChanged() {
  const queryClient = useQueryClient();
  return (body: HoldBody) => {
    queryClient.setQueryData<HoldBody>(HOLD_KEY, body);
    void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  };
}

function HoldForm({ hold, onDone }: { hold: ClearingHold | null; onDone: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const clock = useClock();
  const changed = useHoldChanged();
  const [note, setNote] = useState(hold?.note ?? '');
  const [ends, setEnds] = useState<Ends>(hold?.endsAt == null ? 'by_hand' : 'at_time');
  const [time, setTime] = useState(hold?.endsAt == null ? '' : dates.time(new Date(hold.endsAt)));
  /** The day a hold being changed ends on: changing it keeps that date, however far ahead. */
  const keptDay = hold?.endsAt == null ? null : dates.day(new Date(hold.endsAt));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The end the time field means: on the day a changed hold ends, or else today in the user's zone,
   * or tomorrow once that has passed. The clock is read now, at submit, so a dialog left open a
   * while does not pick a time already gone.
   */
  function endsAt(): Date {
    const now = clock.now();
    if (keptDay !== null) {
      const kept = dates.instant(keptDay, time);
      if (kept.getTime() > now.getTime()) return kept;
    }
    const today = dates.day(now);
    const at = dates.instant(today, time);
    return at.getTime() > now.getTime() ? at : dates.instant(dayAfter(today), time);
  }

  const keptDayText =
    keptDay === null
      ? ''
      : dates.calendarDay(keptDay, { weekday: 'short', day: 'numeric', month: 'short' });

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PUT('/api/hold', {
        body: {
          note: note.trim(),
          endsAt: ends === 'at_time' ? endsAt().toISOString() : null,
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not accept the hold.`);
        return;
      }
      changed(data);
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="m-0 text-muted">
        <Trans>
          While the hold lasts, everyone is asked to leave finished prints on the beds, and nobody
          is called to the farm. Everyone who works with the printers is told at once.
        </Trans>
      </p>
      <TextField
        label={t`Why`}
        name="note"
        isRequired
        autoFocus
        maxLength={NOTE_MAX}
        value={note}
        onChange={setNote}
        description={t`Shown on every screen, such as "visitors on site".`}
        validate={(value) => (value.trim() === '' ? t`Say why clearing is on hold.` : null)}
      />
      <SegmentedControl
        label={t`Ends`}
        layout="stacked"
        value={ends}
        onChange={setEnds}
        options={[
          { id: 'by_hand', label: t`When someone ends it` },
          { id: 'at_time', label: t`At a time` },
        ]}
      />
      {ends === 'at_time' && (
        <TextField
          label={t`End time`}
          name="endsAt"
          type="time"
          isRequired
          value={time}
          onChange={setTime}
          description={
            keptDay === null
              ? t`In your time zone. A time already past today means tomorrow.`
              : t`On ${keptDayText}, in your time zone.`
          }
          validate={(value) => (TIME.test(value) ? null : t`Give the time as hours and minutes.`)}
        />
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <PauseOutline size={16} aria-hidden="true" />
          {hold === null ? <Trans>Hold clearing</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

export interface HoldDialogProps {
  /** The hold to change, or null to set a new one. */
  hold: ClearingHold | null;
  isOpen: boolean;
  onClose: () => void;
}

/** Puts the farm on a clearing hold, or changes the hold in force (`clearing.hold`). */
export function HoldDialog({ hold, isOpen, onClose }: HoldDialogProps) {
  const { t } = useLingui();
  return (
    <Modal
      title={hold === null ? t`Hold clearing` : t`Change the hold`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {isOpen && <HoldForm hold={hold} onDone={onClose} />}
    </Modal>
  );
}

/** Ends the hold in force after asking (`clearing.hold`). */
export function EndHoldDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const changed = useHoldChanged();
  return (
    <ConfirmDialog
      title={t`End the clearing hold?`}
      isOpen={isOpen}
      onClose={onClose}
      tone="brass"
      confirmIcon={PlayOutline}
      confirmLabel={t`End hold`}
      onConfirm={async () => {
        const { response, error: failure } = await api.DELETE('/api/hold');
        // Already ended, by someone else or at its end time: there is nothing left to end.
        if (!response.ok && response.status !== 404) {
          return errorMessage(failure) ?? t`The server did not end the hold.`;
        }
        changed({ hold: null });
        return null;
      }}
    >
      <p className="m-0">
        <Trans>
          Plates can be cleared again, and people are called to the farm as usual. Everyone who
          works with the printers is told.
        </Trans>
      </p>
    </ConfirmDialog>
  );
}
