import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import type { WeeklyBreak, WeeklyFreeHours, WeeklyStretch } from '../../app/locations.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { BreaksEditor } from '../schedule/BreaksEditor.tsx';
import { FreeHoursEditor } from '../schedule/FreeHoursEditor.tsx';
import { WeeklyEditor } from '../schedule/WeeklyEditor.tsx';

/** A person and their week at a location; an empty week for someone who has none there. */
export interface WeekOwner {
  userId: string;
  username: string;
  weekly: WeeklyStretch[];
  breaks: WeeklyBreak[];
  freeHours: WeeklyFreeHours[];
}

/**
 * Another person's week at a location, for someone with `presence.manage` (scheduler spec 4.1): the
 * stretches with their flexible ends and the breaks. Saving fetches the calendar and the weeks again.
 */
export function WeekEditorDialog({
  person,
  locationId,
  onClose,
}: {
  person: WeekOwner | null;
  locationId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<WeeklyStretch[] | null>(null);
  const [breaksDraft, setBreaks] = useState<WeeklyBreak[] | null>(null);
  const [freeDraft, setFreeHours] = useState<WeeklyFreeHours[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = person?.username ?? '';
  const weekly = draft ?? person?.weekly ?? [];
  const breaks = breaksDraft ?? person?.breaks ?? [];
  const freeHours = freeDraft ?? person?.freeHours ?? [];

  function close() {
    setDraft(null);
    setBreaks(null);
    setFreeHours(null);
    setError(null);
    onClose();
  }

  async function save() {
    if (person === null) return;
    setPending(true);
    try {
      const { data, error: refused } = await api.PUT('/api/schedules/users/{userId}/{locationId}', {
        params: { path: { userId: person.userId, locationId } },
        body: { weekly, breaks, freeHours },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the week.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['schedules'] });
      void queryClient.invalidateQueries({ queryKey: VISIT_FORECAST_KEY });
      close();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`${name}’s week`}
      wide
      isOpen={person !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <div className="flex flex-col gap-4">
        <WeeklyEditor label={t`${name}’s week`} flexibleEnd value={weekly} onChange={setDraft} />
        <BreaksEditor
          label={t`${name}’s week`}
          value={breaks}
          onChange={setBreaks}
          weekly={weekly}
        />
        <FreeHoursEditor
          label={t`${name}’s week`}
          value={freeHours}
          onChange={setFreeHours}
          weekly={weekly}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" isPending={pending} onPress={() => void save()}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
