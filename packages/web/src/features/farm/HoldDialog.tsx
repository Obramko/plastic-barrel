import { PauseOutline, PlayOutline } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { type ClearingHold, errorMessage, type HoldBody, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { type DayKey, dayAfter, useDates } from '../../app/dates.ts';
import { HOLD_KEY } from '../../app/hold.ts';
import { NOTIFICATIONS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { NoGroupChatWarning } from './NoGroupChatWarning.tsx';

/** As the server allows. */
const NOTE_MAX = 200;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type Ends = 'by_hand' | 'at_time';

/** Whom the hold is told to; a hold covers the whole farm, so "location" is everyone who works here. */
const TELL = ['nobody', 'on_shift', 'location', 'admins'] as const;
type Tell = (typeof TELL)[number];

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
  /** The day the person picked; until they do, the time alone decides the day. */
  const [pickedDay, setPickedDay] = useState<DayKey | null>(null);
  // A changed hold starts from whom it tells; one picked by hand shows as nobody and is kept.
  const stored = hold?.announce.recipients;
  const [tell, setTell] = useState<Tell>(
    typeof stored === 'string' && (TELL as readonly string[]).includes(stored)
      ? (stored as Tell)
      : 'nobody',
  );
  const [groupChats, setGroupChats] = useState(hold?.announce.groupChats ?? false);
  const [endError, setEndError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded] = useState(() => ({ note, ends, time, pickedDay, tell, groupChats }));
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: differs({ note, ends, time, pickedDay, tell, groupChats }, loaded),
    onSave: save,
    formRef,
  });

  /**
   * The end the time field means while no day is picked: on the day a changed hold ends, or else
   * today in the user's zone, or tomorrow once that has passed.
   */
  function nextEnd(now: Date): Date {
    if (keptDay !== null) {
      const kept = dates.instant(keptDay, time);
      if (kept.getTime() > now.getTime()) return kept;
    }
    const today = dates.day(now);
    const at = dates.instant(today, time);
    return at.getTime() > now.getTime() ? at : dates.instant(dayAfter(today), time);
  }

  /** The day the date field shows: the picked one, or the one the time leads to. */
  function shownDay(): DayKey {
    if (pickedDay !== null) return pickedDay;
    const now = clock.now();
    if (TIME.test(time)) return dates.day(nextEnd(now));
    return keptDay ?? dates.day(now);
  }

  /** Sets or changes the hold; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    // The clock is read now, at submit, so a dialog left open a while does not pick a time gone.
    const now = clock.now();
    const at =
      ends === 'at_time'
        ? pickedDay === null
          ? nextEnd(now)
          : dates.instant(pickedDay, time)
        : null;
    if (at !== null && at.getTime() <= now.getTime()) {
      setEndError(t`The end must be in the future.`);
      return false;
    }
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PUT('/api/hold', {
        body: {
          note: note.trim(),
          endsAt: at === null ? null : at.toISOString(),
          // Left out, the server keeps the hold's choice, so an edit of the note does not reset it.
          ...(hold !== null && tell === loaded.tell && groupChats === loaded.groupChats
            ? {}
            : { announce: { recipients: tell, groupChats } }),
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not accept the hold.`);
        return false;
      }
      changed(data);
      return true;
    } catch {
      setError(t`Could not reach the server. Try again.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        validationErrors={endError === null ? {} : { endsAt: endError }}
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
        }}
      >
        <p className="m-0 text-muted">
          <Trans>
            While the hold lasts, everyone is asked to leave finished prints on the beds, and nobody
            is called to the farm.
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
          <div className="flex flex-wrap items-start gap-4">
            <TextField
              label={t`End date`}
              name="endsOn"
              type="date"
              isRequired
              value={shownDay()}
              onChange={(value) => {
                setPickedDay(DAY.test(value) ? value : null);
                setEndError(null);
              }}
              description={t`In your time zone.`}
              validate={(value) => (DAY.test(value) ? null : t`Pick the day the hold ends.`)}
            />
            <TextField
              label={t`End time`}
              name="endsAt"
              type="time"
              isRequired
              value={time}
              onChange={(value) => {
                setTime(value);
                setEndError(null);
              }}
              {...(pickedDay === null && keptDay === null
                ? { description: t`A time already past today means tomorrow.` }
                : {})}
              validate={(value) =>
                TIME.test(value) ? null : t`Give the time as hours and minutes.`
              }
            />
          </div>
        )}
        <Select
          label={t`Tell`}
          layout="stacked"
          value={tell}
          onChange={(value) => setTell(TELL.find((choice) => choice === value) ?? 'nobody')}
          options={[
            { id: 'nobody', label: t`Nobody` },
            { id: 'on_shift', label: t`People on shift` },
            { id: 'location', label: t`Everyone who works at the farm` },
            { id: 'admins', label: t`Admins` },
          ]}
        />
        <Checkbox isSelected={groupChats} onChange={setGroupChats}>
          <Trans>Tell the group chats too</Trans>
        </Checkbox>
        <NoGroupChatWarning
          onlyGroupChats={
            groupChats &&
            tell === 'nobody' &&
            // People picked by hand show as nobody and are kept while the choice is untouched.
            !(hold !== null && typeof stored === 'object' && groupChats === loaded.groupChats)
          }
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <PauseOutline size={16} aria-hidden="true" />
            {hold === null ? <Trans>Hold clearing</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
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
        const { response, error: failure } = await api.DELETE('/api/hold', { body: {} });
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
          Plates can be cleared again, and people are called to the farm as usual. The end is told
          to the people chosen when the hold was set or last changed.
        </Trans>
      </p>
    </ConfirmDialog>
  );
}
