import { Add, CircleDash, Edit, Flash, Moon, Move, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import {
  BLOCK_WARNINGS_KEY,
  BLOCKS_KEY,
  blocksInForce,
  blocksQuery,
  type PrintBlockView,
} from '../../app/blocks.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useSaveSettings, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { useWeekSummary } from '../schedule/WeeklyEditor.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import { bounds } from '../settings/texts.ts';
import { BlockDialog } from './BlockDialog.tsx';
import { useScopeName } from './scope.ts';

/** The three lines that say what a block allows, as the list and the dialog word them. */
export function usePolicyLines(): (policy: PrintBlockView['policy']) => string[] {
  const { t } = useLingui();
  return (policy) => {
    const overrun = policy.overrunMin;
    const preheat = policy.preheatBeforeEndMin;
    return [
      overrun === 0 ? t`prints must end before it` : t`prints may run ${overrun} min into it`,
      preheat === 0 ? t`no pre-heat inside it` : t`pre-heat ${preheat} min before the end`,
      policy.autoStartAfter ? t`starts by itself after` : t`waits for your start after`,
    ];
  };
}

/** "Every week: Mon 22:00–07:00", "since 14:10 until lifted", "Sat 7 Nov, 14:00 – 16:00". */
function useWhen(): (block: PrintBlockView, now: Date) => string {
  const { t } = useLingui();
  const dates = useDates();
  const summary = useWeekSummary();
  return (block, now) => {
    const { timing } = block;
    if (timing.kind === 'weekly') {
      const stretches = summary(timing.stretches);
      return t`Every week: ${stretches}`;
    }
    const from = timing.from === null ? null : new Date(timing.from);
    const started = from === null || from.getTime() <= now.getTime();
    const start =
      from === null
        ? ''
        : started
          ? dates.time(from)
          : dates.format(from, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            });
    const end = timing.until === null ? null : dates.time(new Date(timing.until));
    if (started)
      return end === null ? t`since ${start} until lifted` : t`since ${start} until ${end}`;
    return end === null ? t`${start} until lifted` : t`${start} – ${end}`;
  };
}

function BlockIcon({ block }: { block: PrintBlockView }) {
  const note = block.note.toLowerCase();
  const Icon =
    block.timing.kind === 'weekly'
      ? Moon
      : block.scope.kind === 'printer'
        ? Move
        : note.includes('outage')
          ? WarningAlt
          : block.timing.until !== null
            ? Flash
            : CircleDash;
  return <Icon size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />;
}

function BlockRow({
  block,
  manage,
  now,
  onChange,
  onLift,
}: {
  block: PrintBlockView;
  manage: boolean;
  now: Date;
  onChange: () => void;
  onLift: () => void;
}) {
  const { t } = useLingui();
  const scopeName = useScopeName();
  const policy = usePolicyLines();
  const when = useWhen();
  const note = block.note;
  const by = block.setBy;
  return (
    <li className="flex flex-wrap items-start gap-3 border-rule border-t py-4">
      <BlockIcon block={block} />
      <div className="flex min-w-[14rem] flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-label">{note}</span>
          <span className="rounded-full bg-brass-tint px-2 py-0.5 text-meta text-brass-hi">
            {scopeName(block.scope)}
          </span>
        </div>
        <span>{when(block, now)}</span>
        <ul className="m-0 list-none p-0 text-meta text-muted">
          {policy(block.policy).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <span className="text-meta text-muted">
          <Trans>Set by {by}</Trans>
        </span>
      </div>
      {manage && (
        <div className="flex w-full flex-wrap gap-2 pl-8 desk:w-auto desk:shrink-0 desk:justify-end desk:pl-0">
          <Button variant="quiet" aria-label={t`Change ${note}`} onPress={onChange}>
            <Edit size={16} aria-hidden="true" />
            <span aria-hidden="true">
              <Trans>Change</Trans>
            </span>
          </Button>
          {block.timing.kind === 'once' && (
            <Button aria-label={t`Lift ${note}`} onPress={onLift}>
              <span aria-hidden="true">
                <Trans>Lift</Trans>
              </span>
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** The margin and "finished prints on blocked printers call people", for every block (spec 5.5, 5.12). */
function BlockSettings() {
  const { t } = useLingui();
  const settings = useSettings().data;
  const save = useSaveSettings();
  const farm = settings?.farm;
  const [share, setShare] = useState<number | null>(null);
  const [least, setLeast] = useState<number | null>(null);
  const [call, setCall] = useState<boolean | null>(null);
  const [state, setState] = useState<SaveState>('idle');
  if (farm === undefined) return null;
  const changes = {
    ...(share !== null && share !== farm.blockMarginPct ? { blockMarginPct: share } : {}),
    ...(least !== null && least !== farm.blockMarginMin ? { blockMarginMin: least } : {}),
    ...(call !== null && (call ? 'on' : 'off') !== farm.blockedPrintsCall
      ? { blockedPrintsCall: call ? ('on' as const) : ('off' as const) }
      : {}),
  };

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
    setState(result);
    return result === 'saved';
  }

  return (
    <Section title={<Trans>Settings for all blocks</Trans>}>
      <p className="m-0 text-muted">
        <Trans>Farm-wide. Who may change them: people who manage settings.</Trans>
      </p>
      <SettingsForm
        label={t`Settings for all blocks`}
        submitLabel={t`Save`}
        state={state}
        isDirty={Object.keys(changes).length > 0}
        onSave={submit}
      >
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 font-semibold">
            <Trans>Margin before a block</Trans>
          </legend>
          <div className="flex flex-wrap items-end gap-4">
            <NumberField
              label={t`Share of the plate’s duration, %`}
              value={share ?? farm.blockMarginPct}
              onChange={(value) => {
                setShare(value);
                setState('idle');
              }}
              {...bounds('blockMarginPct')}
              incrementLabel={t`A percent more`}
              decrementLabel={t`A percent less`}
            />
            <NumberField
              label={t`At least, min`}
              value={least ?? farm.blockMarginMin}
              onChange={(value) => {
                setLeast(value);
                setState('idle');
              }}
              {...bounds('blockMarginMin')}
              incrementLabel={t`A minute more`}
              decrementLabel={t`A minute less`}
            />
          </div>
          <p className="m-0 text-meta text-muted">
            <Trans>
              How long before a block starts a plate must end. A longer plate gets a bigger margin.
            </Trans>
          </p>
        </fieldset>
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={call ?? farm.blockedPrintsCall === 'on'}
            onChange={(on) => {
              setCall(on);
              setState('idle');
            }}
            aria-describedby="blocked-prints-call-help"
          >
            <Trans>Finished prints on blocked printers call people</Trans>
          </Switch>
          <p id="blocked-prints-call-help" className="m-0 text-meta text-muted">
            <Trans>
              Off: such printers are listed as “blocked” and nobody is called for them before the
              block ends.
            </Trans>
          </p>
        </div>
      </SettingsForm>
    </Section>
  );
}

/**
 * The print blocks (plan Task 4.6): in force now, weekly and coming up, each with what it allows
 * and who set it, and the settings that hold for every block. A block stops new prints from
 * starting; running prints are never stopped.
 */
export function BlocksPage() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'blocks.manage');
  const settingsManage = me != null && can(me, 'settings.manage');
  const now = useNow(60_000);
  const answer = useQuery(blocksQuery(api));
  const [dialog, setDialog] = useState<PrintBlockView | 'new' | null>(null);
  const blocks = answer.data?.blocks ?? [];
  const inForce = blocksInForce(answer.data, now);
  const weekly = blocks.filter(
    (block) => block.timing.kind === 'weekly' && !inForce.includes(block),
  );
  const coming = blocks.filter((block) => !inForce.includes(block) && !weekly.includes(block));

  async function lift(block: PrintBlockView) {
    // The people told of the block hear that it is lifted, as with a clearing hold that ends.
    await api.DELETE('/api/print-blocks/{id}', {
      params: { path: { id: block.id } },
      body: { announce: block.announce },
    });
    await queryClient.invalidateQueries({ queryKey: BLOCKS_KEY });
    void queryClient.invalidateQueries({ queryKey: BLOCK_WARNINGS_KEY });
  }

  const group = (title: string, list: PrintBlockView[]) =>
    list.length === 0 ? null : (
      <Section title={title} divider={false}>
        <ul className="m-0 list-none p-0">
          {list.map((block) => (
            <BlockRow
              key={block.id}
              block={block}
              manage={manage}
              now={now}
              onChange={() => setDialog(block)}
              onLift={() => void lift(block)}
            />
          ))}
        </ul>
      </Section>
    );

  return (
    <>
      <PageHeader
        title={t`Print blocks`}
        summary={t`A block stops new prints from starting. Running prints are never stopped.`}
        actions={
          manage && (
            <Button variant="brass" onPress={() => setDialog('new')}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add block</Trans>
            </Button>
          )
        }
      />
      <div className="flex max-w-[72rem] flex-col gap-8">
        {answer.data === undefined ? (
          <p role={answer.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {answer.isError ? (
              <Trans>Could not load the print blocks.</Trans>
            ) : (
              <Trans>Loading the print blocks…</Trans>
            )}
          </p>
        ) : blocks.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No blocks. Printers start whenever the scheduler sends a plate.</Trans>
          </p>
        ) : (
          <>
            {group(t`In force now`, inForce)}
            {group(t`Weekly`, weekly)}
            {group(t`Coming up`, coming)}
          </>
        )}
        {settingsManage && <BlockSettings />}
      </div>
      <BlockDialog target={dialog} onClose={() => setDialog(null)} />
    </>
  );
}
