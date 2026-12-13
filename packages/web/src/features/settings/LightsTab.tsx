import { Add, Edit, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { type SettingsBody, useApi } from '../../app/api.ts';
import {
  KIND_PARAMS,
  lightCandidatesQuery,
  type SharedLight,
  type SharedLightBody,
  sharedLightsQuery,
  useLightSaves,
} from '../../app/lightDescriptors.ts';
import { LIGHT_SETTING_KEYS } from '../../app/ownSettings.ts';
import { printersQuery } from '../../app/printers.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { CameraFeeds } from './CameraFeeds.tsx';
import { LightFields } from './LightFields.tsx';
import { LightSettingsFields } from './LightSettingsFields.tsx';
import {
  camerasOf,
  type DraftProblems,
  draftOf,
  hasProblems,
  type LightDefaults,
  type LightDraft,
  newDraft,
  paramsOf,
  problemsOf,
  tuningOf,
} from './lightDraft.ts';
import { useKindNames } from './lightTexts.ts';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { useSettingTexts } from './texts.ts';

type FarmSettings = SettingsBody['farm'];

/** The farm-wide camera light values: what every light follows until a model, a profile or a printer says otherwise. */
function LightDefaultsForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  const changes: Record<string, unknown> = {};
  for (const key of [...LIGHT_SETTING_KEYS, 'visitLights'] as const) {
    if (draft[key] !== farm[key]) changes[key] = draft[key];
  }

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes as FarmSettingsChanges));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Light defaults`}
      submitLabel={t`Save light defaults`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <LightSettingsFields
        level="farm"
        values={draft}
        inherited={null}
        onChange={(key, value) => {
          // The farm has no level above to follow, so a value is never empty here.
          if (value === null) return;
          setDraft((previous) => ({ ...previous, [key]: value }));
          setState('idle');
        }}
      />
      <SegmentedControl
        label={texts.visitLightsLabel}
        layout="stacked"
        value={draft.visitLights}
        onChange={(choice) => {
          setDraft((previous) => ({ ...previous, visitLights: choice }));
          setState('idle');
        }}
        options={[
          { id: 'on', label: texts.on },
          { id: 'off', label: texts.off },
        ]}
        description={texts.visitLightsHelp}
        labelAside={<SettingLevels setting="visitLights" editing="farm" />}
      />
    </SettingsForm>
  );
}

/** A shared light as its form edits it. */
interface SharedDraft {
  light: LightDraft;
  printerIds: string[];
  drivingPrinterId: string | null;
}

function SharedLightForm({
  id,
  initial,
  follows,
  onDone,
}: {
  /** The record being changed; null for a new light. */
  id: string | null;
  initial: SharedDraft;
  follows: LightDefaults;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const saves = useLightSaves();
  const printers = useQuery(printersQuery(api)).data ?? [];
  const [draft, setDraft] = useState(initial);
  const [problems, setProblems] = useState<DraftProblems | null>(null);
  const [noPrinter, setNoPrinter] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  /** Counts the submits that were refused, so focus goes to the first field with a problem. */
  const [refused, setRefused] = useState(0);
  useEffect(() => {
    if (refused === 0) return;
    const root = form.current;
    const first =
      root?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      root?.querySelector<HTMLElement>('input[type="checkbox"]');
    first?.focus();
  }, [refused]);
  const { light } = draft;
  const driven = light.kind !== 'wled_http';
  // The printer that switches the light reports what it can switch; WLED over HTTP has none.
  const driving = draft.drivingPrinterId;
  const found = useQuery({
    ...lightCandidatesQuery(api, { kind: 'printer', id: driving ?? '' }),
    enabled: driven && driving !== null,
  });
  const reported =
    !driven || driving === null ? undefined : (found.data ?? (found.isError ? null : undefined));

  const serving = printers.filter((printer) => draft.printerIds.includes(printer.id));
  const set = (changes: Partial<SharedDraft>) =>
    setDraft((previous) => ({ ...previous, ...changes }));

  function serve(printerId: string, on: boolean) {
    const ids = printers
      .map((printer) => printer.id)
      .filter((one) => (one === printerId ? on : draft.printerIds.includes(one)));
    setNoPrinter(false);
    set({
      printerIds: ids,
      // The printer that switches the light is one of those it serves.
      drivingPrinterId:
        draft.drivingPrinterId !== null && ids.includes(draft.drivingPrinterId)
          ? draft.drivingPrinterId
          : (ids[0] ?? null),
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = problemsOf(light);
    const none = draft.printerIds.length === 0;
    setProblems(found);
    setNoPrinter(none);
    if (hasProblems(found) || none) {
      setRefused((count) => count + 1);
      return;
    }
    const body: SharedLightBody = {
      name: light.name.trim(),
      kind: light.kind,
      params: paramsOf(light),
      cameras: camerasOf(light, false),
      tuning: tuningOf(light, follows),
      printerIds: draft.printerIds,
      drivingPrinterId: driven ? draft.drivingPrinterId : null,
    };
    setPending(true);
    setError(null);
    setAddressError(null);
    try {
      const result = await saves.saveShared(id, body);
      if (result.ok) onDone();
      else if (result.code === 'light_address_refused') setAddressError(result.error);
      else setError(result.error ?? t`The server did not accept the light. Check the fields.`);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const extrasUsed =
    initial.light.camerasText !== '' ||
    initial.light.onDelayS !== null ||
    initial.light.offGraceS !== null ||
    initial.light.control !== null ||
    initial.light.brightnessPct !== null ||
    initial.light.colour !== '';

  return (
    <form
      ref={form}
      noValidate
      aria-label={id === null ? t`Add a light` : t`Change a light`}
      onSubmit={submit}
      className="flex min-w-0 flex-col gap-4"
    >
      <h3 className="m-0 font-semibold text-heading">
        {id === null ? <Trans>Add a light</Trans> : <Trans>Change a light</Trans>}
      </h3>
      <LightFields
        draft={light}
        onChange={(next) => {
          set({ light: next });
          setAddressError(null);
        }}
        autoFocus
        candidates={reported}
        reportedBy="printer"
        problems={problems}
        addressError={addressError}
        cameras={{ picked: false }}
        follows={follows}
        whose="farm"
        fold={{ open: extrasUsed }}
        between={
          <>
            <FieldGroup legend={t`Printers it serves`}>
              {printers.map((printer) => (
                <Checkbox
                  key={printer.id}
                  isSelected={draft.printerIds.includes(printer.id)}
                  onChange={(on) => serve(printer.id, on)}
                >
                  {printer.name}
                </Checkbox>
              ))}
              <p
                className={`m-0 text-meta ${noPrinter ? 'text-err' : 'text-muted'}`}
                role={noPrinter ? 'alert' : undefined}
              >
                <Trans>Pick at least one printer.</Trans>
              </p>
            </FieldGroup>
            {driven && serving.length > 0 && (
              <Select
                label={t`Printer that switches it`}
                layout="stacked"
                value={draft.drivingPrinterId ?? serving[0]?.id ?? ''}
                onChange={(printerId) => set({ drivingPrinterId: printerId })}
                options={serving.map((printer) => ({ id: printer.id, label: printer.name }))}
                description={t`Its Moonraker switches the light.`}
              />
            )}
          </>
        }
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="brass" isPending={pending}>
          {id === null ? <Trans>Add light</Trans> : <Trans>Save light</Trans>}
        </Button>
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </form>
  );
}

/** The lights several printers share: a lamp over a table, a strip along a rack (camera light spec, section 2). */
function SharedLights({ follows }: { follows: LightDefaults }) {
  const { t } = useLingui();
  const api = useApi();
  const saves = useLightSaves();
  const kindNames = useKindNames();
  const lights = useQuery(sharedLightsQuery(api));
  const printers = useQuery(printersQuery(api)).data ?? [];
  /** The light in the form: its record id, or null for a new one. */
  const [editing, setEditing] = useState<{ id: string | null; draft: SharedDraft } | null>(null);
  const [deleting, setDeleting] = useState<SharedLight | null>(null);
  const nameOf = (printerId: string) => printers.find((printer) => printer.id === printerId)?.name;

  function edit(light: SharedLight) {
    setEditing({
      id: light.id,
      draft: {
        light: draftOf({ ...light, cameras: light.cameras }),
        printerIds: light.printerIds,
        drivingPrinterId: light.drivingPrinterId,
      },
    });
  }

  const deletedName = deleting?.name ?? '';

  return (
    <Section
      title={t`Shared lights`}
      divider
      aside={
        <Button
          variant="plain"
          onPress={() =>
            setEditing({
              id: null,
              draft: { light: newDraft(), printerIds: [], drivingPrinterId: null },
            })
          }
        >
          <Add size={16} aria-hidden="true" />
          <Trans>Add a light</Trans>
        </Button>
      }
    >
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          One lamp or strip that several printers use. Looking at a camera of any of them switches
          it on.
        </Trans>
      </p>
      <div
        className={
          editing === null
            ? ''
            : 'flex flex-col gap-6 desk:grid desk:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]'
        }
      >
        {lights.data === undefined ? (
          <p role={lights.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {lights.isError ? (
              <Trans>Could not load the lights.</Trans>
            ) : (
              <Trans>Loading the lights…</Trans>
            )}
          </p>
        ) : lights.data.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No shared lights yet.</Trans>
          </p>
        ) : (
          <ul
            aria-label={t`Shared lights`}
            className="m-0 flex min-w-0 list-none flex-col gap-3 p-0"
          >
            {lights.data.map((light) => {
              const name = light.name;
              const served = light.printerIds.flatMap((id) => nameOf(id) ?? []).join(', ');
              const through =
                light.drivingPrinterId === null ? undefined : nameOf(light.drivingPrinterId);
              return (
                <li key={light.id} className="surface flex flex-col gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-semibold text-text">{name}</span>
                      <span className="text-meta text-muted">
                        {kindNames[light.kind]},{' '}
                        <span className="mono text-text">
                          {KIND_PARAMS[light.kind]
                            .map((key) => light.params[key] ?? '')
                            .join(' / ')}
                        </span>
                        {through !== undefined && <>, {t`through ${through}`}</>}
                      </span>
                    </div>
                    <div className="flex items-center">
                      <Button
                        variant="quiet"
                        aria-label={t`Edit ${name}`}
                        onPress={() => edit(light)}
                      >
                        <Edit size={16} aria-hidden="true" />
                        <Trans>Edit</Trans>
                      </Button>
                      <Button
                        variant="quietDanger"
                        size="icon"
                        aria-label={t`Delete ${name}`}
                        onPress={() => setDeleting(light)}
                      >
                        <TrashCan size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  <p className="m-0 border-rule border-t pt-2 text-meta text-muted">
                    <Trans>Serves</Trans> <span className="font-semibold text-text">{served}</span>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {editing !== null && (
          <SharedLightForm
            // A new draft for another light, so the form never shows the previous one's fields.
            key={editing.id ?? 'new'}
            id={editing.id}
            initial={editing.draft}
            follows={follows}
            onDone={() => setEditing(null)}
          />
        )}
      </div>
      <ConfirmDialog
        title={t`Delete ${deletedName}?`}
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        confirmLabel={t`Delete light`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          if (deleting === null) return null;
          const result = await saves.deleteShared(deleting.id);
          return result.ok ? null : (result.error ?? t`The server did not delete the light.`);
        }}
      >
        <Trans>
          Printers that use this light will no longer have it. Its mode and its own values go with
          it.
        </Trans>
      </ConfirmDialog>
    </Section>
  );
}

/** What a light with no value of its own follows on the farm. */
function farmFollows(farm: FarmSettings): LightDefaults {
  return {
    onDelayS: farm.lightOnDelayS,
    offGraceS: farm.lightOffGraceS,
    control: farm.lightControl,
    brightnessPct: farm.lightBrightnessPct,
    colour: farm.lightColour,
  };
}

/**
 * The Lights tab of the farm settings (camera light spec, sections 2, 7 and 8): the farm-wide light
 * defaults, and the lights several printers share. Needs `lights.manage`, because a light chooses
 * the names and addresses the server calls.
 */
export function LightsTab({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  return (
    <>
      <Section title={t`Light defaults`} divider={false}>
        <p className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            For the whole farm. A printer model, a profile or a printer can set its own.
          </Trans>
        </p>
        <LightDefaultsForm farm={farm} />
      </Section>
      <SharedLights follows={farmFollows(farm)} />
      <CameraFeeds />
    </>
  );
}
