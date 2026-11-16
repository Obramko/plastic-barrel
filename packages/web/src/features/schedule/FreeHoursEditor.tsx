import { useLingui } from '@lingui/react/macro';
import type { WeeklyFreeHours, WeeklyStretch } from '../../app/locations.ts';
import { WeeklySpansEditor } from './WeeklySpansEditor.tsx';

export interface FreeHoursEditorProps {
  /** What the week is, for the labels of the controls: "Staffed hours", "My week". */
  label: string;
  value: WeeklyFreeHours[];
  onChange: (freeHours: WeeklyFreeHours[]) => void;
  /** The week the hours lie in: new ones fall on the days it has hours. */
  weekly: WeeklyStretch[];
}

/**
 * The free hours of a weekly schedule (scheduler spec 17.4): the hours in which whoever the week
 * belongs to has time for plates that need more care. They are saved with the week, mark its
 * stretches and add no presence.
 */
export function FreeHoursEditor({ label, value, onChange, weekly }: FreeHoursEditorProps) {
  const { t } = useLingui();
  return (
    <WeeklySpansEditor
      value={value}
      onChange={onChange}
      weekly={weekly}
      initial={{ from: '10:00', to: '16:00' }}
      texts={{
        title: t`Free hours`,
        description: t`Hours that repeat every week with time for plates that need more care. In them the scheduler lets such plates go first. Outside them it starts one only when nothing else fits. “Busy” ends them for that day.`,
        none: t`No free hours.`,
        list: t`${label}: free hours`,
        from: (number) => t`Free hours ${number}, from`,
        to: (number) => t`Free hours ${number}, to`,
        days: (number) => t`Days of free hours ${number}`,
        remove: (number) => t`Remove free hours ${number}`,
        backwards: t`Free hours must end after they start, on the same day.`,
        noDay: t`Pick at least one day.`,
        add: t`Add free hours`,
      }}
    />
  );
}
