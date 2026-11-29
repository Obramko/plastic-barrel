import { Time } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import {
  hoursKey,
  hoursQuery,
  type LocationHours,
  type LocationView,
} from '../../app/locations.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { BreaksEditor } from '../schedule/BreaksEditor.tsx';
import { ExceptionsList } from '../schedule/ExceptionsList.tsx';
import { type IsoDay, WeeklyEditor } from '../schedule/WeeklyEditor.tsx';
import { DayModeField } from './DayModeField.tsx';

function HoursForm({
  location,
  zone,
  stored,
  onDone,
}: {
  location: LocationView;
  zone: string;
  stored: LocationHours;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(stored.weekly);
  const [breaks, setBreaks] = useState(stored.breaks);
  const [assumed, setAssumed] = useState<number[]>(stored.assumedDays);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.PUT('/api/locations/{id}/hours', {
        params: { path: { id: location.id } },
        body: {
          weekly: draft,
          breaks,
          // A day without hours has no mode to keep.
          assumedDays: assumed.filter((day) => draft.some((stretch) => stretch.day === day)),
        },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the hours.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: hoursKey(location.id) });
      void queryClient.invalidateQueries({ queryKey: ['schedules'] });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-muted">
        <Trans>
          When the location works. Under each day, choose whether someone is always there during
          these hours or only may be.
        </Trans>
      </p>
      <Alert tone="info">
        <span className="inline-flex items-center gap-2">
          <Time size={16} aria-hidden="true" className="sr-only" />
          <Trans>Hours are in the location’s time zone: {zone}.</Trans>
        </span>
      </Alert>
      <WeeklyEditor
        label={t`Working hours`}
        value={draft}
        onChange={setDraft}
        dayFooter={(day: IsoDay, dayName) => (
          <DayModeField
            dayName={dayName}
            value={assumed.includes(day) ? 'maybe' : 'always'}
            onChange={(mode) =>
              setAssumed((days) =>
                mode === 'maybe'
                  ? [...days.filter((d) => d !== day), day]
                  : days.filter((d) => d !== day),
              )
            }
          />
        )}
      />
      <BreaksEditor label={t`Working hours`} value={breaks} onChange={setBreaks} weekly={draft} />
      <ExceptionsList locationId={location.id} zone={zone} owner={{ kind: 'hours' }} />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="brass" isPending={pending} onPress={() => void save()}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </div>
  );
}

export interface StaffedHoursDialogProps {
  location: LocationView | null;
  zone: string;
  onClose: () => void;
}

/**
 * The working hours of a location (scheduler spec 4.1a): a weekly editor with each day's mode
 * (location hours mode spec 5), the breaks and the exceptions.
 */
export function StaffedHoursDialog({ location, zone, onClose }: StaffedHoursDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const hours = useQuery({ ...hoursQuery(api, location?.id ?? ''), enabled: location !== null });
  const name = location?.name ?? '';
  return (
    <Modal
      title={t`Working hours: ${name}`}
      wide
      isOpen={location !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {location !== null &&
        (hours.data === undefined ? (
          <p className="m-0 text-muted" role="status">
            <Trans>Loading the hours…</Trans>
          </p>
        ) : (
          <HoursForm location={location} zone={zone} stored={hours.data} onDone={onClose} />
        ))}
    </Modal>
  );
}
