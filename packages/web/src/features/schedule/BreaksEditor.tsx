import { useLingui } from '@lingui/react/macro';
import type { WeeklyBreak, WeeklyStretch } from '../../app/locations.ts';
import { WeeklySpansEditor } from './WeeklySpansEditor.tsx';

export { daysWithHours } from './WeeklySpansEditor.tsx';

export interface BreaksEditorProps {
  /** What the week is, for the labels of the controls: "Working hours", "My week". */
  label: string;
  value: WeeklyBreak[];
  onChange: (breaks: WeeklyBreak[]) => void;
  /** The week the breaks cut: a new break falls on the days it has hours. */
  weekly: WeeklyStretch[];
}

/**
 * The breaks of a weekly schedule (scheduler spec 4.1b): pauses such as lunch, each with its local
 * hours and the weekdays it falls on. They are saved with the week and cut its stretches.
 */
export function BreaksEditor({ label, value, onChange, weekly }: BreaksEditorProps) {
  const { t } = useLingui();
  return (
    <WeeklySpansEditor
      value={value}
      onChange={onChange}
      weekly={weekly}
      initial={{ from: '12:00', to: '13:00' }}
      texts={{
        title: t`Breaks`,
        description: t`Pauses that repeat every week, such as lunch. A break counts as away: no visit reminders then, and prints are planned to finish before or after it.`,
        none: t`No breaks.`,
        list: t`${label}: breaks`,
        from: (number) => t`Break ${number}, from`,
        to: (number) => t`Break ${number}, to`,
        days: (number) => t`Days of break ${number}`,
        remove: (number) => t`Remove break ${number}`,
        backwards: t`A break must end after it starts, on the same day.`,
        noDay: t`Pick at least one day.`,
        add: t`Add a break`,
      }}
    />
  );
}
