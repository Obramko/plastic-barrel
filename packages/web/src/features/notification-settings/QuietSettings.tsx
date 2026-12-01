import { NotificationOff, Report, Notification as Ring } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  CHAT_SHELVES,
  type ChatShelf,
  type QuietMode,
  type QuietModes,
} from '@plastic-barrel/core';
import { useDevice } from '../../app/device.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { endsNextDay, type IsoDay, TimeInput, useDayNames } from '../schedule/WeeklyEditor.tsx';
import { useRoutingWords } from './RoutingTable.tsx';

/** One quiet window of a weekday: local "HH:MM" times, a `to` at or before `from` ends next day. */
export interface QuietWindowValue {
  day: number;
  from: string;
  to: string;
}

const DAYS: readonly IsoDay[] = [1, 2, 3, 4, 5, 6, 7];
/** A new window starts as a night. */
const NIGHT = { from: '23:00', to: '07:00' };

/**
 * The week of quiet windows, at most one per weekday, with "Same as Monday" and room for another
 * way to fill it, such as a group's staffed hours.
 */
export function QuietWeek({
  label,
  weekly,
  onChange,
  fill,
}: {
  /** Names the list for screen readers: "Quiet hours every week". */
  label: string;
  weekly: QuietWindowValue[];
  onChange: (weekly: QuietWindowValue[]) => void;
  fill?: React.ReactNode;
}) {
  const { t } = useLingui();
  const names = useDayNames();
  const windowOf = (day: IsoDay) => weekly.find((window) => window.day === day);
  const monday = windowOf(1);
  const change = (next: QuietWindowValue[]) => onChange([...next].sort((a, b) => a.day - b.day));
  const setDay = (day: IsoDay, window: { from: string; to: string } | null) => {
    const others = weekly.filter((candidate) => candidate.day !== day);
    change(window === null ? others : [...others, { day, ...window }]);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 font-semibold text-label">
          <Trans>Every week</Trans>
        </h3>
        <div className="flex flex-wrap gap-2">
          {fill}
          <Button
            variant="quiet"
            isDisabled={monday === undefined}
            onPress={() =>
              monday !== undefined &&
              change(DAYS.map((day) => ({ day, from: monday.from, to: monday.to })))
            }
          >
            <Trans>Same as Monday on every day</Trans>
          </Button>
        </div>
      </div>
      <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
        {DAYS.map((day) => {
          const window = windowOf(day);
          const name = names[day];
          return (
            <li
              key={day}
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-rule border-b py-1"
            >
              <Checkbox
                isSelected={window !== undefined}
                onChange={(on) => setDay(day, on ? NIGHT : null)}
                className="w-40"
              >
                {name}
              </Checkbox>
              {window !== undefined && (
                <span className="inline-flex min-h-9 items-center gap-1 rounded-control border border-control-edge px-2.5">
                  <TimeInput
                    label={t`${name} from`}
                    value={window.from}
                    onChange={(from) => setDay(day, { from, to: window.to })}
                  />
                  <span aria-hidden="true">–</span>
                  <TimeInput
                    label={t`${name} to`}
                    value={window.to}
                    onChange={(to) => setDay(day, { from: window.from, to })}
                  />
                  {endsNextDay(window) && (
                    <span className="text-meta text-muted">
                      <Trans>until the next day</Trans>
                    </span>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * What each shelf does inside quiet hours (release spec 5.5): as by day, silent, or into the
 * morning report. Three buttons on a computer, a list on a phone, as the shelf table. "Danger to
 * the hardware still rings" sits under the Now row, which it belongs to.
 */
export function QuietModesList({
  modes,
  onChange,
  dangerRings,
  onDangerRings,
}: {
  modes: QuietModes;
  onChange: (modes: QuietModes) => void;
  dangerRings: boolean;
  onDangerRings: (on: boolean) => void;
}) {
  const { t } = useLingui();
  const device = useDevice();
  const { shelves } = useRoutingWords();
  const options: SegmentedOption<QuietMode>[] = [
    { id: 'as_day', label: t`As by day`, icon: Ring },
    { id: 'silent', label: t`Silent`, icon: NotificationOff },
    { id: 'report', label: t`Into the report`, icon: Report },
  ];
  const set = (shelf: ChatShelf, mode: QuietMode) => onChange({ ...modes, [shelf]: mode });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="m-0 font-semibold text-label">
        <Trans>Inside quiet hours</Trans>
      </h3>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          “Into the report” sends nothing at night and puts the event into the morning report.
        </Trans>
      </p>
      <ul aria-label={t`Inside quiet hours`} className="m-0 flex list-none flex-col p-0">
        {CHAT_SHELVES.map((shelf) => {
          const word = shelves[shelf];
          const name = word.label;
          return (
            <li
              key={shelf}
              className="flex flex-col gap-2 border-rule border-b py-3 desk:flex-row desk:items-start desk:justify-between"
            >
              <span className="flex flex-col gap-0.5 desk:w-1/3">
                <span className="font-medium">{name}</span>
                <span className="text-meta text-muted">{word.help}</span>
              </span>
              <span className="flex flex-col items-start gap-2 desk:w-2/3">
                {device === 'computer' ? (
                  <SegmentedControl
                    label={t`${name} inside quiet hours`}
                    labelHidden
                    options={options}
                    value={modes[shelf]}
                    onChange={(mode) => set(shelf, mode)}
                  />
                ) : (
                  <Select
                    label={t`${name} inside quiet hours`}
                    labelSize="small"
                    layout="stacked"
                    options={options.map((option) => ({ id: option.id, label: option.label }))}
                    value={modes[shelf]}
                    onChange={(mode) => set(shelf, mode as QuietMode)}
                  />
                )}
                {shelf === 'now' && modes.now !== 'as_day' && (
                  <Switch isSelected={dangerRings} onChange={onDangerRings}>
                    <Trans>Danger to the hardware still rings</Trans>
                  </Switch>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A channel a report can go to. */
export interface ReportChannel {
  id: string;
  label: string;
}

/**
 * The evening and the morning report (release spec 5.5): a switch per channel, or one switch for a
 * chat of its own, such as a group.
 */
export function ReportSwitches({
  channels,
  evening,
  morning,
  onChange,
}: {
  channels: ReportChannel[];
  evening: string[];
  morning: string[];
  onChange: (kind: 'evening' | 'morning', channels: string[]) => void;
}) {
  const { t } = useLingui();
  const reports = [
    {
      kind: 'evening' as const,
      label: t`Evening report`,
      help: t`When quiet hours start: what prints through the night, what finishes before morning and stands until then, which printers are free with nothing to do.`,
      on: evening,
    },
    {
      kind: 'morning' as const,
      label: t`Morning report`,
      help: t`When quiet hours end: what finished, what failed and why, how many plates wait to be cleared, when the first visit is. A quiet night is one short line.`,
      on: morning,
    },
  ];
  const toggle = (on: string[], channel: string, selected: boolean) =>
    selected ? [...new Set([...on, channel])] : on.filter((id) => id !== channel);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="m-0 font-semibold text-label">
        <Trans>Reports</Trans>
      </h3>
      <ul aria-label={t`Reports`} className="m-0 flex list-none flex-col p-0">
        {reports.map((report) => (
          <li
            key={report.kind}
            className="flex flex-col gap-2 border-rule border-b py-3 desk:flex-row desk:items-start desk:justify-between"
          >
            <span className="flex flex-col gap-0.5 desk:w-1/3">
              <span className="font-medium">{report.label}</span>
              <span className="text-meta text-muted">{report.help}</span>
            </span>
            <span className="flex flex-wrap gap-x-6 gap-y-2 desk:w-2/3">
              {channels.length === 1 && channels[0] !== undefined ? (
                <Switch
                  isSelected={report.on.includes(channels[0].id)}
                  onChange={(selected) =>
                    onChange(report.kind, toggle(report.on, channels[0]?.id ?? '', selected))
                  }
                  aria-label={`${report.label}: ${channels[0].label}`}
                >
                  {channels[0].label}
                </Switch>
              ) : (
                channels.map((channel) => (
                  <Checkbox
                    key={channel.id}
                    isSelected={report.on.includes(channel.id)}
                    onChange={(selected) =>
                      onChange(report.kind, toggle(report.on, channel.id, selected))
                    }
                    aria-label={`${report.label}: ${channel.label}`}
                  >
                    {channel.label}
                  </Checkbox>
                ))
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
