import { Information } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';

/** What a day of a location's working hours means (location hours mode spec 2). */
export type DayMode = 'always' | 'maybe';

export interface DayModeFieldProps {
  dayName: string;
  value: DayMode;
  onChange: (mode: DayMode) => void;
}

/** Both modes in words, for the information button beside the switch. */
function ModesExplained() {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">
        <Trans>
          <strong className="font-semibold">Someone is always there.</strong> Someone is at the
          location during these hours, even when nobody set their own hours. People’s own hours add
          to them.
        </Trans>
      </p>
      <p className="m-0">
        <Trans>
          <strong className="font-semibold">Someone may be there.</strong> Visits are planned on
          these hours until someone sets when they will be here. Once anyone has their own hours on
          that day, only theirs count, for the whole day: someone until 16:00 means nobody after
          16:00.
        </Trans>
      </p>
    </div>
  );
}

/**
 * The mode of one day of a location's working hours: someone is always there, or only may be
 * (location hours mode spec 5.2), with a button that explains both.
 */
export function DayModeField({ dayName, value, onChange }: DayModeFieldProps) {
  const { t } = useLingui();
  const label = t`${dayName}: who is there`;
  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1 desk:flex-none">
        <SegmentedControl<DayMode>
          label={label}
          labelHidden
          fill
          options={[
            { id: 'always', label: t`Someone is always there` },
            { id: 'maybe', label: t`Someone may be there` },
          ]}
          value={value}
          onChange={onChange}
        />
      </div>
      <DialogTrigger>
        <Button variant="quiet" size="icon" aria-label={t`What the modes mean`}>
          <Information size={16} aria-hidden="true" />
        </Button>
        <Popover
          placement="bottom end"
          className="surface w-80 max-w-[calc(100vw-2rem)] p-4 shadow-surface"
        >
          <Dialog aria-label={t`What the modes mean`} className="outline-none">
            <ModesExplained />
          </Dialog>
        </Popover>
      </DialogTrigger>
    </div>
  );
}
