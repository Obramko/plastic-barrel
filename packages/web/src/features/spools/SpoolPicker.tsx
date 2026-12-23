import { Information } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Label, Radio, RadioGroup } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Chip } from '../production/bits.tsx';
import {
  FILAMENT_PROFILES_KEY,
  filamentProfilesQuery,
  namedColoursQuery,
  SPOOLMAN_FILAMENTS_KEY,
  SPOOLS_KEY,
  type SpoolList,
  type SpoolRow,
  spoolmanFilamentsQuery,
  spoolsQuery,
  useRefreshCatalog,
} from '../production/queries.ts';
import { ALL, NO_FILTERS, SpoolFilters, type SpoolFilterValues } from './SpoolFilters.tsx';
import { SpoolGramsSource } from './SpoolGrams.tsx';
import { SpoolLabel } from './SpoolLabel.tsx';
import { labelSpoolOfRow } from './spoolLabel.ts';

/** Spools per group before "Show more", as the server's default. */
export const SPOOL_PAGE = 20;

export interface SpoolPickerProps {
  isOpen: boolean;
  onClose: () => void;
  /** The printer the spool goes on. */
  printer: { id: string; name: string };
  /** The tool it goes on, on a printer that keeps a spool per tool. */
  tool?: number;
  /** The spool on that tool now, where `change` starts; null for none. */
  spoolId?: string | null;
  /**
   * The filament profile the spool is for, such as the one the next plate's slot uses; null when
   * nothing names one, and then every spool is listed alike.
   */
  profileId: string | null;
  /** The next plate on the printer, for the context line. */
  next?: { plateName: string; slot: number };
  /**
   * `change` picks the spool that is on the printer now; `replaced` says a new spool replaced the
   * loaded one, and lists unused spools of the loaded filament first.
   */
  mode: 'change' | 'replaced';
  /** The filament loaded now, for `replaced`. */
  loadedFilamentId?: string;
  /** The run whose next slot the spool is for: it goes on the printer and into the run (spec 6.1). */
  runId?: string;
  /**
   * A print paused mid-print that the spool goes into. The list is then for the slot it goes to,
   * whose filament profile stands in for a null `profileId`, and offers "Compatible only" and
   * "Order colours only", both on.
   */
  pausedRunId?: string;
  /** Answers with the spool instead of putting it on the printer, for a choice made elsewhere. */
  onChoose?: (spoolId: string) => void;
  /** Called once the farm took the spool. */
  onDone: () => void;
}

/**
 * The spool picker (M2a spec 2.9, decision 19): one dialog wherever a person picks the spool that is
 * on a printer. It needs Spoolman; a farm without one enters filament by hand elsewhere, and a farm
 * with one has no "by hand" choice here.
 */
export function SpoolPicker(props: SpoolPickerProps) {
  const { t } = useLingui();
  const title =
    props.mode === 'replaced'
      ? t`Spool replaced on ${props.printer.name}`
      : t`Filament on ${props.printer.name}`;
  return (
    <Modal
      title={title}
      wide
      isOpen={props.isOpen}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* Mounted only while open, so every opening starts from the profile's own filters. */}
      <PickerBody {...props} />
    </Modal>
  );
}

function PickerBody({
  onClose,
  printer,
  profileId,
  next,
  mode,
  loadedFilamentId,
  runId,
  pausedRunId,
  tool,
  spoolId,
  onChoose,
  onDone,
}: SpoolPickerProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const mayMap = me != null && can(me, 'filaments.map');
  const refresh = useRefreshCatalog();
  const fromSpoolman = useSpoolmanRefresh();
  const profiles = useQuery(filamentProfilesQuery(api));
  const printerProfiles = useQuery(profilesQuery(api));
  const filaments = useQuery(spoolmanFilamentsQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const [compatibleOnly, setCompatibleOnly] = useState(true);
  const [orderColoursOnly, setOrderColoursOnly] = useState(true);

  const [filters, setFilters] = useState<SpoolFilterValues | null>(null);
  // A paused print names its slot's profile in the list's answer, which the list before keeps.
  const [lastRun, setLastRun] = useState<SpoolList['run']>(null);
  const shownProfileId = profileId ?? lastRun?.profileId ?? null;
  const profile = profiles.data?.find((entry) => entry.id === shownProfileId);
  const startMaterial = profile?.material ?? ALL;
  const values = filters ?? { ...NO_FILTERS, material: startMaterial };
  const [limit, setLimit] = useState(SPOOL_PAGE);
  const [otherOpen, setOtherOpen] = useState(false);
  const [picked, setPicked] = useState<SpoolRow | null>(null);
  const [saveLink, setSaveLink] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const waitsForProfile = profileId !== null && profiles.data === undefined;
  const list = useQuery({
    ...spoolsQuery(api, {
      ...(profileId === null ? {} : { profileId }),
      search: values.search,
      // An empty material is every material; left out, the server would take the profile's.
      material: values.material === ALL ? '' : values.material,
      ...(values.maker === ALL ? {} : { maker: values.maker }),
      ...(values.colour === ALL ? {} : { colour: values.colour }),
      state: values.state,
      ...(mode === 'replaced' && loadedFilamentId !== undefined
        ? { firstOf: loadedFilamentId }
        : {}),
      ...(pausedRunId === undefined
        ? {}
        : { runId: pausedRunId, compatibleOnly, orderColoursOnly }),
      limit,
    }),
    enabled: !waitsForProfile,
    placeholderData: keepPreviousData,
  });
  const data = list.data;
  const run = data?.run ?? null;
  if (run !== null && run.profileId !== lastRun?.profileId) setLastRun(run);
  const many = data !== undefined && data.total > SPOOL_PAGE;
  const everyRow = data === undefined ? [] : [...data.linked.spools, ...data.other.spools];
  const selected =
    picked ?? (data === undefined ? null : firstPick(data, mode, printer.id, spoolId));
  const takeFrom =
    selected?.printer != null && selected.printer.id !== printer.id ? selected.printer : null;
  // Only someone who may save the link is asked about it; anyone else uses the spool this time.
  const asksLink = mayMap && profile !== undefined && selected?.link === 'not_linked';
  const unknown =
    shownProfileId === null || data?.linked.spools.some((row) => row.link === 'unknown');

  function change(nextValues: SpoolFilterValues) {
    setFilters(nextValues);
    setLimit(SPOOL_PAGE);
  }

  async function use() {
    if (selected === null) return;
    setPending(true);
    setError(null);
    const problem = await write(selected).catch(
      () => t`Could not reach the server. Try again in a moment.`,
    );
    setPending(false);
    if (problem !== null) {
      setError(problem);
      return;
    }
    refresh(SPOOLS_KEY, PRINTERS_KEY, FILAMENT_PROFILES_KEY);
    onDone();
    onClose();
  }

  async function write(row: SpoolRow): Promise<string | null> {
    if (asksLink && saveLink && profile !== undefined) {
      const { error: refused } = await api.POST('/api/filament-profiles/{id}/filaments', {
        params: { path: { id: profile.id } },
        body: { filamentIds: [row.filament.id] },
      });
      if (refused !== undefined) return errorMessage(refused) ?? t`The link was not saved.`;
    }
    if (onChoose !== undefined) {
      onChoose(row.id);
      return null;
    }
    const path = { params: { path: { id: printer.id } } };
    const chosen =
      takeFrom === null ? { spoolId: row.id } : { spoolId: row.id, takeFromPrinterId: takeFrom.id };
    const on = tool === undefined ? {} : { tool };
    const { error: refused } =
      runId !== undefined
        ? await api.POST('/api/print-runs/{id}/next-spool', {
            params: { path: { id: runId } },
            body: chosen,
          })
        : mode === 'replaced' && takeFrom === null
          ? await api.POST('/api/printers/{id}/spool-replaced', {
              ...path,
              body: { spoolId: row.id, ...on },
            })
          : await api.PUT('/api/printers/{id}/filament', { ...path, body: { ...chosen, ...on } });
    return refused === undefined ? null : (errorMessage(refused) ?? t`The spool was not taken.`);
  }

  const printerProfileName =
    profile === undefined
      ? undefined
      : printerProfiles.data?.find((entry) => entry.id === profile.printerProfileId)?.name;
  const materials = [
    ...new Set((filaments.data?.filaments ?? []).map((filament) => filament.material)),
  ];
  const makers = [...new Set((filaments.data?.filaments ?? []).flatMap((f) => f.vendor ?? []))];
  const compatibleBox = run !== null && profile !== undefined && profile.filamentIds.length > 0;
  const coloursBox = run?.colourRules === true;
  const narrowed = (compatibleBox && compatibleOnly) || (coloursBox && orderColoursOnly);
  const hidden =
    data !== undefined &&
    !narrowed &&
    profile !== undefined &&
    filters === null &&
    values.material === profile.material
      ? data.total - data.found
      : 0;

  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        {mode === 'replaced' ? (
          <Trans>Pick the spool you put on. Unused spools of the same filament come first.</Trans>
        ) : (
          <Trans>Pick the spool that is on the printer now. Spoolman tracks it from here.</Trans>
        )}
      </p>
      {profile !== undefined && (
        <p className="m-0 flex items-start gap-2 rounded-control border border-rule px-3 py-2.5">
          <Information size={16} aria-hidden="true" className="mt-1 shrink-0 text-muted" />
          <span>
            {next !== undefined ? (
              <Trans>
                Next on {printer.name}: {next.plateName}, slot {next.slot} uses the profile{' '}
                <strong>{profile.name}</strong> ({printerProfileName ?? '…'}).
              </Trans>
            ) : (
              <Trans>
                For the profile <strong>{profile.name}</strong> ({printerProfileName ?? '…'}).
              </Trans>
            )}
          </span>
        </p>
      )}
      <SpoolmanState status={data?.spoolman} />
      <SpoolFilters
        values={values}
        onChange={change}
        materials={materials}
        makers={makers}
        colourNames={(named.data ?? []).map((entry) => entry.name)}
        {...(many ? { chips: data.colours } : {})}
        found={data?.found ?? 0}
        total={data?.total ?? 0}
      />
      {(compatibleBox || coloursBox) && (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {compatibleBox && (
            <Checkbox isSelected={compatibleOnly} onChange={setCompatibleOnly}>
              <Trans>Compatible only</Trans>
            </Checkbox>
          )}
          {coloursBox && (
            <Checkbox isSelected={orderColoursOnly} onChange={setOrderColoursOnly}>
              <Trans>Order colours only</Trans>
            </Checkbox>
          )}
        </div>
      )}
      {hidden > 0 && (
        <p className="m-0 text-meta text-muted">
          {t({
            message: plural(hidden, {
              one: 'The material starts as the profile’s own. # spool of other materials is hidden by it.',
              other:
                'The material starts as the profile’s own. # spools of other materials are hidden by it.',
            }),
          })}
        </p>
      )}
      {data !== undefined && fromSpoolman.isPending && (
        <p role="status" className="m-0 text-meta text-muted">
          <Trans>Checking Spoolman for new spools…</Trans>
        </p>
      )}
      {data === undefined ? (
        <p role={list.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {list.isError ? (
            <Trans>Could not load the spools.</Trans>
          ) : (
            <Trans>Loading the spools…</Trans>
          )}
        </p>
      ) : data.found === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No spool matches the filters.</Trans>
        </p>
      ) : (
        <RadioGroup
          aria-label={t`Spool`}
          value={selected?.id ?? null}
          onChange={(id) => {
            setPicked(everyRow.find((row) => row.id === id) ?? null);
            setSaveLink(false);
            setError(null);
          }}
          className="flex max-h-[50dvh] flex-col gap-5 overflow-y-auto"
        >
          {data.linked.count > 0 && (
            <SpoolGroup
              title={
                unknown
                  ? shownProfileId === null
                    ? t`All spools`
                    : t`All spools: the profile has no links yet`
                  : many
                    ? t`Linked to ${profile?.name ?? ''}: ${data.linked.count}`
                    : t`Linked to ${profile?.name ?? ''}`
              }
              group={data.linked}
              printerId={printer.id}
              withProfile={shownProfileId !== null}
              onMore={() => setLimit((value) => value + SPOOL_PAGE)}
            />
          )}
          {data.other.count > 0 && (
            <SpoolGroup
              title={many ? t`Other spools: ${data.other.count}` : t`Other spools`}
              hint={t`The farm does not know that these suit this profile. You can still use one.`}
              group={data.other}
              printerId={printer.id}
              withProfile
              onMore={() => setLimit((value) => value + SPOOL_PAGE)}
              {...(many ? { folded: !otherOpen, onFold: () => setOtherOpen((open) => !open) } : {})}
            />
          )}
        </RadioGroup>
      )}
      {selected !== null && asksLink && profile !== undefined && (
        <RadioGroup
          value={saveLink ? 'save' : 'once'}
          onChange={(value) => setSaveLink(value === 'save')}
          className="flex flex-col gap-2"
        >
          <Label className="font-medium">
            <Trans>
              {selected.filament.name} is not linked to {profile.name}
            </Trans>
          </Label>
          <Choice value="once" title={t`Use it this time only`}>
            <Trans>Nothing is saved. Next time it is offered as not linked again.</Trans>
          </Choice>
          <Choice value="save" title={t`Save the link`}>
            <Trans>
              {profile.name} accepts {selected.filament.name} from now on, on every plate that uses
              it.
            </Trans>
          </Choice>
        </RadioGroup>
      )}
      {takeFrom !== null && selected !== null && (
        <Alert tone={takeFrom.printing || onChoose !== undefined ? 'error' : 'warning'}>
          {onChoose !== undefined ? (
            <Trans>
              Spool №{selected.id} is on {takeFrom.name}. Pick another spool.
            </Trans>
          ) : takeFrom.printing ? (
            <Trans>
              <strong>
                {takeFrom.name} is printing from spool №{selected.id}.
              </strong>{' '}
              It cannot be taken off until the print ends. Pick another spool.
            </Trans>
          ) : (
            <Trans>
              <strong>
                Spool №{selected.id} is on {takeFrom.name} now.
              </strong>{' '}
              To put it on {printer.name} it has to come off {takeFrom.name}, which is left without
              a known filament. {takeFrom.name} is idle.
            </Trans>
          )}
        </Alert>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={
            selected === null ||
            takeFrom?.printing === true ||
            (onChoose !== undefined && takeFrom !== null)
          }
          onPress={() => void use()}
        >
          {takeFrom !== null && !takeFrom.printing && onChoose === undefined
            ? t`Take it off ${takeFrom.name} and use it`
            : t`Use this spool`}
        </Button>
      </div>
    </>
  );
}

/**
 * Asks the server to read Spoolman now, once per opening, and then reads the spool lists again, so a
 * spool just added in Spoolman shows without waiting for the server's cached list to age out. The
 * cached list shows meanwhile; `isPending` holds until the new list is in.
 */
function useSpoolmanRefresh() {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = useMutation({
    mutationFn: async () => {
      await api.POST('/api/spoolman/refresh');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: SPOOLS_KEY }),
        queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY }),
      ]);
    },
  });
  const { mutate } = refresh;
  // Development runs an effect twice; the farm needs one read of Spoolman per opening.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    mutate();
  }, [mutate]);
  return refresh;
}

/**
 * The spool the picker starts on: for "Spool replaced" the first unused spool of the loaded filament,
 * else the spool on the printer now, or on its tool (`onTool`).
 */
function firstPick(
  data: SpoolList,
  mode: SpoolPickerProps['mode'],
  printerId: string,
  onTool: string | null | undefined,
) {
  const rows = [...data.linked.spools, ...data.other.spools];
  if (mode === 'replaced') {
    const first = rows[0];
    return first !== undefined && first.state === 'new' && first.printer === null ? first : null;
  }
  if (onTool !== undefined) return rows.find((row) => row.id === onTool) ?? null;
  return rows.find((row) => row.printer?.id === printerId) ?? null;
}

/** What to know about the farm's Spoolman beside a list of its spools; nothing while it answers. */
export function SpoolmanState({ status }: { status: SpoolList['spoolman'] | undefined }) {
  if (status === 'unconfigured') {
    return (
      <Alert tone="info">
        <Trans>The farm has no Spoolman. Add one under Farm settings, External services.</Trans>
      </Alert>
    );
  }
  if (status === 'unavailable') {
    return (
      <Alert tone="warning">
        <Trans>Spoolman cannot be reached, so the list may be out of date.</Trans>
      </Alert>
    );
  }
  if (status === 'rejected') {
    return (
      <Alert tone="error">
        <Trans>
          Spoolman refused the farm’s login or password, so the list may be out of date. Check them
          under Farm settings, External services.
        </Trans>
      </Alert>
    );
  }
  return null;
}

/** One group of spools to pick from, inside a `RadioGroup` whose values are spool ids. */
export function SpoolGroup({
  title,
  hint,
  group,
  printerId,
  withProfile,
  onMore,
  folded,
  onFold,
}: {
  title: string;
  hint?: string;
  group: SpoolList['linked'];
  printerId: string;
  /** Whether the spools stand against a profile, so an unknown link is worth saying. */
  withProfile: boolean;
  onMore: () => void;
  /** Set on a foldable group. */
  folded?: boolean;
  onFold?: () => void;
}) {
  const { t } = useLingui();
  const hintId = useId();
  const left = group.count - group.spools.length;
  return (
    <fieldset
      className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
      {...(hint !== undefined ? { 'aria-describedby': hintId } : {})}
    >
      <legend className="mb-1 p-0 font-medium">
        {onFold === undefined ? (
          title
        ) : (
          <button
            type="button"
            aria-expanded={folded !== true}
            onClick={onFold}
            className="min-h-11 cursor-pointer border-0 bg-transparent p-0 font-medium text-brass-hi"
          >
            {title}
          </button>
        )}
      </legend>
      {hint !== undefined && (
        <p id={hintId} className="m-0 text-meta text-muted">
          {hint}
        </p>
      )}
      {folded !== true && (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {group.spools.map((row) => (
              <li key={row.id}>
                <SpoolOption row={row} printerId={printerId} withProfile={withProfile} />
              </li>
            ))}
          </ul>
          {left > 0 && (
            <Button variant="quiet" onPress={onMore} className="self-start">
              {t({ message: plural(Math.min(left, SPOOL_PAGE), { other: 'Show # more' }) })}
            </Button>
          )}
        </>
      )}
    </fieldset>
  );
}

function SpoolOption({
  row,
  printerId,
  withProfile,
}: {
  row: SpoolRow;
  printerId: string;
  withProfile: boolean;
}) {
  const { t } = useLingui();
  const { filament } = row;
  const elsewhere = row.printer !== null && row.printer.id !== printerId;
  const badges: ReactNode[] = [];
  if (elsewhere) badges.push(<Chip key="printer">{t`on another printer`}</Chip>);
  if (row.link === 'not_linked') badges.push(<Chip key="link">{t`not linked`}</Chip>);
  if (row.link === 'other_material') badges.push(<Chip key="link">{t`other material`}</Chip>);
  if (row.link === 'unknown' && withProfile) {
    badges.push(<Chip key="link">{t`not known yet`}</Chip>);
  }
  return (
    <Radio
      value={row.id}
      className="group flex min-h-14 cursor-pointer items-center gap-3 rounded-control border border-rule px-3 py-2 outline-brass-hi data-[focus-visible]:outline-2 data-[selected]:border-brass/60 data-[selected]:bg-brass-tint"
    >
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-control-edge group-data-[selected]:border-brass-hi"
      >
        <span className="hidden size-2.5 rounded-full bg-brass-hi group-data-[selected]:block" />
      </span>
      <span className="min-w-0 grow">
        <SpoolLabel
          spool={labelSpoolOfRow(row)}
          left={null}
          extra={
            filament.multiColourKind === 'coaxial' ? (
              <span className="flex">
                <Chip>{t`coextruded`}</Chip>
              </span>
            ) : undefined
          }
        />
      </span>
      {badges.length > 0 && <span className="flex flex-wrap justify-end gap-1">{badges}</span>}
      <span className="flex shrink-0 flex-col items-end">
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="mono">
            {row.remainingG === null ? '—' : t`${Math.round(row.remainingG)} g`}
          </span>
          <SpoolGramsSource spool={row} />
        </span>
        <span className="whitespace-nowrap text-meta text-muted">
          {row.printer !== null
            ? t`on ${row.printer.name}`
            : row.state === 'new'
              ? t({ message: 'new', context: 'spool' })
              : t({ message: 'started', context: 'spool' })}
        </span>
      </span>
    </Radio>
  );
}

function Choice({
  value,
  title,
  isDisabled = false,
  children,
}: {
  value: string;
  title: string;
  isDisabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Radio
      value={value}
      isDisabled={isDisabled}
      className="group flex cursor-pointer items-start gap-3 rounded-control border border-rule px-3 py-2.5 outline-brass-hi data-[disabled]:cursor-not-allowed data-[focus-visible]:outline-2 data-[selected]:border-brass/60 data-[selected]:bg-brass-tint data-[disabled]:opacity-60"
    >
      <span
        aria-hidden="true"
        className="mt-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-control-edge group-data-[selected]:border-brass-hi"
      >
        <span className="hidden size-2.5 rounded-full bg-brass-hi group-data-[selected]:block" />
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-meta text-muted">{children}</span>
      </span>
    </Radio>
  );
}
