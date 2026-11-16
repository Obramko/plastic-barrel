import { Trans, useLingui } from '@lingui/react/macro';
import type { BedLevelAvailability } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import {
  inheritedValues,
  type OwnValues,
  ownChanges,
  ownValues,
  type PrinterSettingLevels,
  printerSettingsKey,
  printerSettingsQuery,
  takesUtf8,
} from '../../app/ownSettings.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { swapChanges, swapInherited, swapValues } from '../../app/swapSettings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Section } from '../../ui/Section.tsx';
import { controlQuery, macroCandidatesQuery } from '../control/queries.ts';
import { LightsBlock } from '../models/LightsBlock.tsx';
import { BedLevelSettings } from '../settings/BedLevelSettings.tsx';
import { LightSettingsFields } from '../settings/LightSettingsFields.tsx';
import { followsOf } from '../settings/lightDraft.ts';
import { MaintenanceSettings, type PrinterDefaults } from '../settings/MaintenanceSettings.tsx';
import { OwnSettingsFields, StartSettingsFields } from '../settings/OwnSettingsFields.tsx';
import {
  ServiceFilesSettings,
  serviceSizesRefused,
  useFarmLanguage,
} from '../settings/ServiceFilesSettings.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import { SwapSettingsGroup } from '../settings/SwapSettingsFields.tsx';
import { PrinterPathLine } from './PrinterPathLine.tsx';

/** The sections of the printer settings page that show a part of the own settings. */
export type OwnSettingsPart = 'scheduler' | 'own' | 'maintenance' | 'service' | 'lights';

/** One form with one save, so a value typed in one section goes with the others. */
function OwnSettingsForm({
  printerId,
  levels,
  availability,
  part,
}: {
  printerId: string;
  levels: PrinterSettingLevels;
  availability: BedLevelAvailability;
  part: OwnSettingsPart | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const language = useFarmLanguage();
  const stored = ownValues(levels, 'printer');
  const [draft, setDraft] = useState(stored);
  // How the scheduler chooses the plate goes by where the printer stands, not by what it is.
  const storedSwap = swapValues(levels, 'printer');
  const [swap, setSwap] = useState(storedSwap);
  const [state, setState] = useState<SaveState>('idle');
  const changes = { ...ownChanges(draft, stored), ...swapChanges(swap, storedSwap) };
  // What a printer follows while a field is empty: its profile's value, else its model's, else the farm's.
  const inherited = inheritedValues(levels, 'printer');
  // The plate choice follows the printer's place, else its location, else the farm.
  const swapFollows = swapInherited(levels, 'printer');
  const change = (values: OwnValues) => {
    setDraft(values);
    setState('idle');
  };

  async function save(): Promise<boolean> {
    // The sizes field says what is wrong with its value; nothing goes to the server until it is fixed.
    if (serviceSizesRefused(draft)) return false;
    setState('pending');
    const result = await runSave(async () => {
      const { data, error } = await api.PUT('/api/printers/{id}/settings', {
        params: { path: { id: printerId } },
        body: changes,
      });
      if (data === undefined) return { ok: false, error: errorMessage(error) };
      queryClient.setQueryData(printerSettingsKey(printerId), data);
      setDraft(ownValues(data, 'printer'));
      setSwap(swapValues(data, 'printer'));
      return { ok: true };
    });
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Own settings`}
      submitLabel={t`Save own settings`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={save}
    >
      <div data-section="scheduler" hidden={part !== 'scheduler'} className="flex flex-col gap-6">
        <SwapSettingsGroup
          level="printer"
          values={swap}
          inherited={swapFollows}
          onChange={(key, value) => {
            setSwap((previous) => ({ ...previous, [key]: value }));
            setState('idle');
          }}
        />
        <FieldGroup
          legend={t`Print start`}
          description={t`An empty field follows the printer’s profile, then its model, then the farm.`}
        >
          <StartSettingsFields
            level="printer"
            values={draft}
            inherited={inherited}
            onChange={change}
          />
        </FieldGroup>
      </div>
      <div data-section="own" hidden={part !== 'own'} className="flex flex-col gap-6">
        <OwnSettingsFields
          level="printer"
          values={draft}
          inherited={inherited}
          onChange={change}
          withoutStart
        />
      </div>
      <div
        data-section="maintenance"
        hidden={part !== 'maintenance'}
        className="flex flex-col gap-6"
      >
        <BedLevelSettings
          level="printer"
          values={draft}
          inherited={inherited}
          availability={availability}
          onChange={(key, value) => {
            setDraft((previous) => ({ ...previous, [key]: value }));
            setState('idle');
          }}
        />
        <PrinterMaintenance
          printerId={printerId}
          values={draft}
          inherited={inherited}
          onChange={(key, value) => {
            setDraft((previous) => ({ ...previous, [key]: value }));
            setState('idle');
          }}
        />
      </div>
      <div data-section="service" hidden={part !== 'service'} className="flex flex-col gap-6">
        <ServiceFilesSettings
          level="printer"
          values={draft}
          inherited={inherited}
          language={language}
          utf8={takesUtf8(draft, inherited)}
          withoutTitle
          onChange={(values) => {
            setDraft((previous) => ({ ...previous, ...values }));
            setState('idle');
          }}
        />
      </div>
      <div data-section="lights" hidden={part !== 'lights'} className="flex flex-col gap-6">
        <p className="m-0 max-w-prose text-muted">
          {t`For this printer’s lights; an empty value follows its profile, its model or the farm.`}
        </p>
        <LightSettingsFields
          level="printer"
          values={draft}
          inherited={inherited}
          onChange={(key, value) => {
            setDraft((previous) => ({ ...previous, [key]: value }));
            setState('idle');
          }}
        />
      </div>
    </SettingsForm>
  );
}

/**
 * The printer's maintenance macros and allow-list (printer control spec 12.11), with the macros it
 * lists and what it has of its own for each action.
 */
function PrinterMaintenance({
  printerId,
  values,
  inherited,
  onChange,
}: {
  printerId: string;
  values: OwnValues;
  inherited: ReturnType<typeof inheritedValues>;
  onChange: Parameters<typeof MaintenanceSettings>[0]['onChange'];
}) {
  const api = useApi();
  const candidates = useQuery(macroCandidatesQuery(api, printerId)).data ?? [];
  const bindings = useQuery(controlQuery(api, printerId)).data?.bindings;
  const name = useQuery(printersQuery(api)).data?.find((view) => view.id === printerId)?.name;
  const own = (binding: { command: string; from: string } | null | undefined) =>
    binding?.from === 'printer' ? binding.command : null;
  const defaults: PrinterDefaults | undefined =
    bindings === undefined
      ? undefined
      : {
          loadFilamentMacro: own(bindings.load_filament),
          unloadFilamentMacro: own(bindings.unload_filament),
          levelMacro: own(bindings.level),
          bedMeshMacro: own(bindings.bed_mesh),
          screwsTiltMacro: own(bindings.screws_tilt),
          coldPullMacro: null,
        };
  return (
    <MaintenanceSettings
      level="printer"
      values={values}
      inherited={inherited}
      onChange={onChange}
      candidates={candidates}
      {...(defaults === undefined ? {} : { printerDefaults: defaults })}
      ownerName={name ?? ''}
    />
  );
}

/**
 * The printer's own lights, with the model's and the profile's it can switch off. The profile list is
 * read only for someone who may change lights, to find the printer's model.
 */
function PrinterLights({
  printerId,
  profileId,
  cameras,
  levels,
}: {
  printerId: string;
  profileId: string | null;
  cameras: readonly string[];
  levels: PrinterSettingLevels;
}) {
  const api = useApi();
  const profiles = useQuery(profilesQuery(api));
  const modelId = profiles.data?.find((profile) => profile.id === profileId)?.modelId;
  return (
    <LightsBlock
      owner={{ kind: 'printer', id: printerId }}
      candidates={{ kind: 'printer', id: printerId }}
      cameras={cameras}
      above={[
        ...(profileId === null ? [] : [{ kind: 'profile' as const, id: profileId }]),
        ...(modelId === undefined ? [] : [{ kind: 'model' as const, id: modelId }]),
      ]}
      follows={followsOf(levels)}
    />
  );
}

/**
 * The printer's own cooling time, offline delay, bed level check and scheduler settings
 * (`PUT /api/printers/{id}/settings`); an empty field uses its profile's value, else its model's,
 * else the farm's (spec 9.4b), and for choosing the plate its place's, else its location's, else the
 * farm's (ADR 0013).
 */
export function PrinterOwnSettings({
  printerId,
  availability,
  profileId = null,
  cameras = [],
  part,
}: {
  printerId: string;
  /** Whether the printer has a bed probe and a `bed_mesh` section (bed level spec 10.1). */
  availability: BedLevelAvailability;
  /** The printer's profile, whose model's lights it inherits. */
  profileId?: string | null;
  /** The names of the printer's cameras, for the lights that shine for one of them. */
  cameras?: readonly string[];
  /** The part to show; null while another section of the page is open. */
  part: OwnSettingsPart | null;
}) {
  const api = useApi();
  const me = useMe().data;
  const levels = useQuery(printerSettingsQuery(api, printerId));
  const title = {
    scheduler: <Trans>Scheduler</Trans>,
    own: <Trans>Own settings</Trans>,
    maintenance: <Trans>Maintenance</Trans>,
    service: <Trans>Service files</Trans>,
    lights: <Trans>Light settings</Trans>,
  }[part ?? 'own'];
  return (
    <div hidden={part === null}>
      <Section title={title} divider={false}>
        {levels.data === undefined ? (
          <p role={levels.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {levels.isError ? (
              <Trans>Could not load the printer’s own settings.</Trans>
            ) : (
              <Trans>Loading the printer’s own settings…</Trans>
            )}
          </p>
        ) : (
          <>
            <OwnSettingsForm
              printerId={printerId}
              levels={levels.data}
              availability={availability}
              part={part}
            />
            <div hidden={part !== 'own'}>
              <PrinterPathLine printerId={printerId} profileId={profileId} />
            </div>
            {me != null && can(me, 'lights.manage') && (
              <div hidden={part !== 'lights'}>
                <PrinterLights
                  printerId={printerId}
                  profileId={profileId}
                  cameras={cameras}
                  levels={levels.data}
                />
              </div>
            )}
          </>
        )}
      </Section>
    </div>
  );
}
