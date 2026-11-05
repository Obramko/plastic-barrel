import { Add, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form, ToggleButton } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { BLOCK_WARNINGS_KEY, BLOCKS_KEY, type PrintBlockView } from '../../app/blocks.ts';
import { useNow } from '../../app/clock.ts';
import { useDates, zonedInstant } from '../../app/dates.ts';
import { locationsQuery } from '../../app/locations.ts';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { addDays, localDay } from '../schedule/ExceptionsList.tsx';
import {
  endsNextDay,
  ISO_DAYS,
  type IsoDay,
  TimeInput,
  useDayNames,
} from '../schedule/WeeklyEditor.tsx';

type ScopeKind = PrintBlockView['scope']['kind'];
type Tell = 'nobody' | 'on_shift' | 'location' | 'admins';
type Preset = 'night' | 'cut' | 'moving' | 'outage';

/** One row of a weekly block: the days it runs and its local hours. */
interface WeeklyRow {
  days: IsoDay[];
  from: string;
  to: string;
}

interface Draft {
  note: string;
  scope: ScopeKind;
  targetId: string;
  kind: 'once' | 'weekly';
  fromDay: string;
  fromTime: string;
  untilDay: string;
  untilTime: string;
  weekly: WeeklyRow[];
  overrunMin: number;
  preheatBeforeEndMin: number;
  autoStartAfter: boolean;
  measurementsAllowed: boolean;
  tell: Tell;
  groupChats: boolean;
}

const EVERY_DAY: IsoDay[] = [...ISO_DAYS];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** "14:00" in `zone`. */
function wallTime(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/**
 * The form of a new block, or of `target` with its window read in `zone`: the zone its times are
 * typed in, the location's or the farm's, whatever the person's own zone is.
 */
function useForm(
  target: PrintBlockView | null,
  today: string,
  defaultLocation: string,
  zone: string,
): Draft {
  const { t } = useLingui();
  if (target === null) {
    return {
      note: t`Night at home`,
      scope: 'location',
      targetId: defaultLocation,
      kind: 'weekly',
      fromDay: today,
      fromTime: '',
      untilDay: '',
      untilTime: '',
      weekly: [{ days: EVERY_DAY, from: '22:00', to: '07:00' }],
      overrunMin: 0,
      preheatBeforeEndMin: 10,
      autoStartAfter: true,
      measurementsAllowed: false,
      tell: 'nobody',
      groupChats: false,
    };
  }
  const { timing, scope } = target;
  const from = timing.kind === 'once' && timing.from !== null ? new Date(timing.from) : null;
  const until = timing.kind === 'once' && timing.until !== null ? new Date(timing.until) : null;
  const rows: WeeklyRow[] = [];
  if (timing.kind === 'weekly') {
    for (const stretch of timing.stretches) {
      const row = rows.find((entry) => entry.from === stretch.from && entry.to === stretch.to);
      const day = stretch.day as IsoDay;
      if (row === undefined) rows.push({ days: [day], from: stretch.from, to: stretch.to });
      else row.days.push(day);
    }
  }
  const recipients = target.announce.recipients;
  return {
    note: target.note,
    scope: scope.kind,
    targetId: scope.kind === 'farm' ? defaultLocation : scope.id,
    kind: timing.kind,
    fromDay: from === null ? today : localDay(from, zone),
    fromTime: from === null ? '' : wallTime(from, zone),
    untilDay: until === null ? '' : localDay(until, zone),
    untilTime: until === null ? '' : wallTime(until, zone),
    weekly: rows.length > 0 ? rows : [{ days: EVERY_DAY, from: '22:00', to: '07:00' }],
    ...target.policy,
    tell: typeof recipients === 'string' ? recipients : 'nobody',
    groupChats: target.announce.groupChats,
  };
}

function BlockForm({ target, onDone }: { target: PrintBlockView | null; onDone: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const dates = useDates();
  const dayNames = useDayNames('short');
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const places = useQuery(placesQuery(api)).data ?? [];
  const printers = useQuery(printersQuery(api)).data ?? [];
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const defaultLocation = locations.find((location) => location.isDefault)?.id ?? '';
  const today = localDay(now, farmZone);
  // The zone a stored block's times are read in: its location's, else the farm's.
  const storedZone = (() => {
    if (target === null || target.scope.kind === 'farm') return farmZone;
    const { kind, id } = target.scope;
    const locationId =
      kind === 'location'
        ? id
        : kind === 'place'
          ? places.find((place) => place.id === id)?.locationId
          : printers.find((printer) => printer.id === id)?.location.id;
    return locations.find((location) => location.id === locationId)?.timeZone ?? farmZone;
  })();
  const initial = useForm(target, today, defaultLocation, storedZone);
  const [draft, setDraft] = useState(initial);
  const [preset, setPreset] = useState<Preset | null>(target === null ? 'night' : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));

  const targets =
    draft.scope === 'location' ? locations : draft.scope === 'place' ? places : printers;
  const targetId = targets.some((entry) => entry.id === draft.targetId)
    ? draft.targetId
    : (targets[0]?.id ?? '');
  const locationOf = (): string | null => {
    if (draft.scope === 'farm') return null;
    if (draft.scope === 'location') return targetId;
    if (draft.scope === 'place')
      return places.find((place) => place.id === targetId)?.locationId ?? null;
    return printers.find((printer) => printer.id === targetId)?.location.id ?? null;
  };
  const location = locations.find((entry) => entry.id === locationOf());
  const zone = draft.scope === 'farm' ? farmZone : (location?.timeZone ?? farmZone);

  function applyPreset(next: Preset) {
    setPreset(next);
    const labels: Record<Preset, string> = {
      night: t`Night at home`,
      cut: t`Planned power cut`,
      moving: t`Moving a printer`,
      outage: t`Power outage`,
    };
    setDraft((previous) => {
      const note =
        Object.values(labels).includes(previous.note) || previous.note === ''
          ? labels[next]
          : previous.note;
      const base = { ...previous, note, measurementsAllowed: false };
      switch (next) {
        case 'night':
          return {
            ...base,
            kind: 'weekly',
            scope: previous.scope === 'farm' ? 'location' : previous.scope,
            weekly: [{ days: EVERY_DAY, from: '22:00', to: '07:00' }],
            overrunMin: 0,
            preheatBeforeEndMin: 10,
            autoStartAfter: true,
          };
        case 'cut':
          return {
            ...base,
            kind: 'once',
            scope: 'farm',
            fromDay: addDays(today, 1),
            fromTime: '14:00',
            untilDay: addDays(today, 1),
            untilTime: '16:00',
            overrunMin: 30,
            preheatBeforeEndMin: 0,
            autoStartAfter: false,
          };
        case 'moving':
          return {
            ...base,
            kind: 'once',
            scope: 'printer',
            fromDay: today,
            fromTime: '',
            untilDay: '',
            untilTime: '',
            overrunMin: 0,
            preheatBeforeEndMin: 0,
            autoStartAfter: false,
          };
        case 'outage':
          return {
            ...base,
            kind: 'once',
            scope: 'farm',
            fromDay: today,
            fromTime: '',
            untilDay: '',
            untilTime: '',
            overrunMin: 0,
            preheatBeforeEndMin: 0,
            autoStartAfter: false,
          };
      }
    });
  }

  const startAt =
    draft.kind === 'once' && DAY.test(draft.fromDay) && TIME.test(draft.fromTime)
      ? zonedInstant(draft.fromDay, draft.fromTime, zone)
      : now;
  const untilAt =
    draft.kind === 'once' && DAY.test(draft.untilDay) && TIME.test(draft.untilTime)
      ? zonedInstant(draft.untilDay, draft.untilTime, zone)
      : null;
  // The running prints in the block's reach that will not end before its start plus its overrun.
  const reached = printers.filter((printer) =>
    draft.scope === 'farm'
      ? true
      : draft.scope === 'location'
        ? printer.location.id === targetId
        : draft.scope === 'place'
          ? printer.place?.id === targetId
          : printer.id === targetId,
  );
  const late =
    draft.kind === 'once'
      ? reached.filter(
          (printer) =>
            printer.endsAt !== null &&
            Date.parse(printer.endsAt) > startAt.getTime() + draft.overrunMin * 60_000,
        )
      : [];

  async function save() {
    setPending(true);
    setError(null);
    const scope =
      draft.scope === 'farm' ? { kind: 'farm' as const } : { kind: draft.scope, id: targetId };
    const timing =
      draft.kind === 'once'
        ? {
            kind: 'once' as const,
            from: TIME.test(draft.fromTime) ? startAt.toISOString() : null,
            until: untilAt?.toISOString() ?? null,
          }
        : {
            kind: 'weekly' as const,
            stretches: draft.weekly.flatMap((row) =>
              [...row.days].sort().map((day) => ({ day, from: row.from, to: row.to })),
            ),
          };
    const body = {
      note: draft.note.trim(),
      scope,
      timing,
      policy: {
        overrunMin: draft.overrunMin,
        preheatBeforeEndMin: draft.preheatBeforeEndMin,
        autoStartAfter: draft.autoStartAfter,
        measurementsAllowed: draft.measurementsAllowed,
      },
      announce: { recipients: draft.tell, groupChats: draft.groupChats },
    };
    try {
      const { data, error: refused } =
        target === null
          ? await api.POST('/api/print-blocks', { body })
          : await api.PUT('/api/print-blocks/{id}', { params: { path: { id: target.id } }, body });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the block. Check the fields.`);
        return;
      }
      queryClient.setQueryData(BLOCK_WARNINGS_KEY, data.warnings);
      await queryClient.invalidateQueries({ queryKey: BLOCKS_KEY });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const presets: { id: Preset; label: string }[] = [
    { id: 'night', label: t`Night at home` },
    { id: 'cut', label: t`Planned power cut` },
    { id: 'moving', label: t`Moving a printer` },
    { id: 'outage', label: t`Power outage` },
  ];

  return (
    <Form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {target === null && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 font-semibold">
            <Trans>Start from</Trans>
          </legend>
          <div className="flex flex-wrap gap-2">
            {presets.map((entry) => (
              <ToggleButton
                key={entry.id}
                isSelected={preset === entry.id}
                onChange={() => applyPreset(entry.id)}
                className="min-h-11 cursor-pointer rounded-full border border-rule bg-transparent px-4 text-text outline-brass-hi hover:bg-surface-hover data-[selected]:border-brass/70 data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2"
              >
                {entry.label}
              </ToggleButton>
            ))}
          </div>
        </fieldset>
      )}
      <TextField
        label={t`Note, shown to everyone`}
        isRequired
        maxLength={200}
        value={draft.note}
        onChange={(value) => set('note', value)}
        description={t`The scheduler never reads it.`}
        validate={(value) => (value.trim() === '' ? t`Say why, so people understand.` : null)}
      />
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-2 p-0 font-semibold">
          <Trans>Where</Trans>
        </legend>
        <div className="grid gap-4 desk:grid-cols-2">
          <Select
            label={t`Applies to`}
            layout="stacked"
            value={draft.scope}
            onChange={(value) => set('scope', value as ScopeKind)}
            options={[
              { id: 'farm', label: t`The whole farm` },
              { id: 'location', label: t`A location` },
              { id: 'place', label: t`A place` },
              { id: 'printer', label: t`A printer` },
            ]}
          />
          {draft.scope !== 'farm' && targets.length > 0 && (
            <Select
              label={
                draft.scope === 'location'
                  ? t`Location`
                  : draft.scope === 'place'
                    ? t`Place`
                    : t`Printer`
              }
              layout="stacked"
              value={targetId}
              onChange={(value) => set('targetId', value)}
              options={targets.map((entry) => ({ id: entry.id, label: entry.name }))}
            />
          )}
        </div>
        <p className="m-0 text-meta text-muted">
          {draft.scope === 'farm'
            ? t`Times are in the farm’s zone, ${zone}, and the block is in force on every location at once.`
            : t`Times are in the location’s zone: ${zone}.`}
        </p>
      </fieldset>
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-2 p-0 font-semibold">
          <Trans>When</Trans>
        </legend>
        <SegmentedControl
          label={t`When`}
          labelHidden
          value={draft.kind}
          onChange={(value) => set('kind', value)}
          options={[
            { id: 'once', label: t`Once` },
            { id: 'weekly', label: t`Every week` },
          ]}
        />
        {draft.kind === 'once' ? (
          <div className="grid gap-4 desk:grid-cols-2">
            <div className="flex flex-col gap-2">
              <TextField
                label={t`From, date`}
                type="date"
                value={draft.fromDay}
                onChange={(value) => set('fromDay', value)}
              />
              <TextField
                label={t`From, time`}
                inputMode="numeric"
                placeholder="HH:MM"
                maxLength={5}
                value={draft.fromTime}
                onChange={(value) => set('fromTime', value)}
                description={t`Empty: now.`}
                validate={(value) =>
                  value !== '' && !TIME.test(value)
                    ? t`Give the time as hours and minutes.`
                    : value === '' && draft.fromDay !== '' && draft.fromDay !== today
                      ? t`Give the time too, or clear the date.`
                      : null
                }
              />
            </div>
            <div className="flex flex-col gap-2">
              <TextField
                label={t`Until, date`}
                type="date"
                value={draft.untilDay}
                onChange={(value) => set('untilDay', value)}
                validate={(value) =>
                  value === '' && draft.untilTime !== ''
                    ? t`Give the date too, or clear the time.`
                    : null
                }
              />
              <TextField
                label={t`Until, time`}
                inputMode="numeric"
                placeholder="HH:MM"
                maxLength={5}
                value={draft.untilTime}
                onChange={(value) => set('untilTime', value)}
                description={t`Empty: until someone lifts it.`}
                validate={(value) =>
                  value !== '' && !TIME.test(value)
                    ? t`Give the time as hours and minutes.`
                    : value === '' && draft.untilDay !== ''
                      ? t`Give the time too, or clear the date.`
                      : null
                }
              />
            </div>
          </div>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {draft.weekly.map((row, index) => {
              const update = (patch: Partial<WeeklyRow>) =>
                set(
                  'weekly',
                  draft.weekly.map((other, i) => (i === index ? { ...other, ...patch } : other)),
                );
              const number = index + 1;
              return (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id; their place is theirs
                  key={index}
                  className="flex flex-col gap-2 rounded-surface border border-rule p-3"
                >
                  <fieldset
                    aria-label={t`Days of stretch ${number}`}
                    className="m-0 flex flex-wrap gap-1.5 border-0 p-0"
                  >
                    {ISO_DAYS.map((day) => (
                      <ToggleButton
                        key={day}
                        isSelected={row.days.includes(day)}
                        onChange={(on) =>
                          update({
                            days: on ? [...row.days, day] : row.days.filter((d) => d !== day),
                          })
                        }
                        className="min-h-9 min-w-11 cursor-pointer rounded-full border border-rule bg-transparent px-3 text-text outline-brass-hi data-[selected]:border-brass/70 data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2"
                      >
                        {dayNames[day]}
                      </ToggleButton>
                    ))}
                  </fieldset>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex min-h-11 items-center gap-1 rounded-control border border-control-edge px-2.5">
                      <TimeInput
                        label={t`Stretch ${number}, from`}
                        value={row.from}
                        onChange={(from) => update({ from })}
                      />
                      <span aria-hidden="true">–</span>
                      <TimeInput
                        label={t`Stretch ${number}, to`}
                        value={row.to}
                        onChange={(to) => update({ to })}
                      />
                    </span>
                    {endsNextDay(row) && (
                      <span className="text-meta text-pause">
                        <Trans>Ends the next day.</Trans>
                      </span>
                    )}
                    {draft.weekly.length > 1 && (
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={t`Remove stretch ${number}`}
                        onPress={() =>
                          set(
                            'weekly',
                            draft.weekly.filter((_, i) => i !== index),
                          )
                        }
                      >
                        <Close size={16} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
            <li>
              <Button
                variant="quiet"
                onPress={() =>
                  set('weekly', [
                    ...draft.weekly,
                    { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' },
                  ])
                }
              >
                <Add size={16} aria-hidden="true" />
                <Trans>Another stretch</Trans>
              </Button>
            </li>
          </ul>
        )}
      </fieldset>
      <fieldset className="m-0 flex flex-col gap-4 border-0 p-0">
        <legend className="mb-2 p-0 font-semibold">
          <Trans>What happens around it</Trans>
        </legend>
        <div className="grid gap-4 desk:grid-cols-2">
          <NumberField
            label={t`A print may still run after it begins for, min`}
            value={draft.overrunMin}
            onChange={(value) => set('overrunMin', value)}
            minValue={0}
            maxValue={7 * 24 * 60}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={t`0: prints must end before the block.`}
          />
          <NumberField
            label={t`Pre-heat may start before it ends by, min`}
            value={draft.preheatBeforeEndMin}
            onChange={(value) => set('preheatBeforeEndMin', value)}
            minValue={0}
            maxValue={24 * 60}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={t`0: no pre-heat inside the block.`}
          />
        </div>
        <ChoiceCards
          label={t`When it ends`}
          columns={2}
          value={draft.autoStartAfter ? 'auto' : 'confirm'}
          onChange={(value) => set('autoStartAfter', value === 'auto')}
          options={[
            { id: 'auto', label: t`Reserved prints start by themselves` },
            { id: 'confirm', label: t`Each reserved print waits for a start confirmation` },
          ]}
        />
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={draft.measurementsAllowed}
            onChange={(on) => set('measurementsAllowed', on)}
            aria-describedby="block-measurements-help"
          >
            <Trans>Bed measurements may run inside it</Trans>
          </Switch>
          <p id="block-measurements-help" className="m-0 text-meta text-muted">
            <Trans>Off: no automatic measurement while the block is in force.</Trans>
          </p>
        </div>
      </fieldset>
      {late.length > 0 && (
        <Alert tone="warning">
          {late
            .map((printer) => {
              const name = printer.name;
              const ends = dates.time(new Date(printer.endsAt ?? ''));
              return t`${name} will not end in time: it ends at ${ends}.`;
            })
            .join(' ')}
        </Alert>
      )}
      <ChoiceCards<Tell>
        label={t`Tell people`}
        value={draft.tell}
        onChange={(value) => set('tell', value)}
        options={[
          { id: 'nobody', label: t`Nobody` },
          { id: 'on_shift', label: t`People on shift during the window` },
          {
            id: 'location',
            label:
              draft.scope === 'farm'
                ? t`Everyone who works at the farm`
                : t`Everyone who works at this location`,
          },
          { id: 'admins', label: t`Admins only` },
        ]}
      />
      <Checkbox isSelected={draft.groupChats} onChange={(on) => set('groupChats', on)}>
        <Trans>Also post in the farm’s group chat</Trans>
      </Checkbox>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {target === null ? <Trans>Add block</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

export interface BlockDialogProps {
  target: PrintBlockView | 'new' | null;
  onClose: () => void;
}

/**
 * Sets or changes a print block (plan Task 4.6): from one of four presets, with the four policy
 * fields and their "0 or no means" texts (spec 5.3), whom to tell (nobody by default) and a live
 * warning about running prints that will not end in time. A farm-wide block runs on the farm's zone
 * and holds on every location at once (H15).
 */
export function BlockDialog({ target, onClose }: BlockDialogProps) {
  const { t } = useLingui();
  return (
    <Modal
      title={target === 'new' ? t`Add block` : t`Change block`}
      wide
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && <BlockForm target={target === 'new' ? null : target} onDone={onClose} />}
    </Modal>
  );
}
