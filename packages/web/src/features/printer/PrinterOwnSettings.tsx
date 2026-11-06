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
} from '../../app/ownSettings.ts';
import { can, useMe } from '../../app/session.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Section } from '../../ui/Section.tsx';
import { LightsBlock } from '../models/LightsBlock.tsx';
import { BedLevelSettings } from '../settings/BedLevelSettings.tsx';
import { LightSettingsFields } from '../settings/LightSettingsFields.tsx';
import { followsOf } from '../settings/lightDraft.ts';
import { MaintenanceGroup } from '../settings/MaintenanceGroup.tsx';
import { OwnSettingsFields } from '../settings/OwnSettingsFields.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import { PrinterPathLine } from './PrinterPathLine.tsx';

function OwnSettingsForm({
  printerId,
  levels,
  availability,
}: {
  printerId: string;
  levels: PrinterSettingLevels;
  availability: BedLevelAvailability;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const stored = ownValues(levels, 'printer');
  const [draft, setDraft] = useState(stored);
  const [state, setState] = useState<SaveState>('idle');
  const changes = ownChanges(draft, stored);
  // What a printer follows while a field is empty: its profile's value, else its model's, else the farm's.
  const inherited = inheritedValues(levels, 'printer');

  async function save(): Promise<boolean> {
    setState('pending');
    const result = await runSave(async () => {
      const { data, error } = await api.PUT('/api/printers/{id}/settings', {
        params: { path: { id: printerId } },
        body: changes,
      });
      if (data === undefined) return { ok: false, error: errorMessage(error) };
      queryClient.setQueryData(printerSettingsKey(printerId), data);
      setDraft(ownValues(data, 'printer'));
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
      <OwnSettingsFields
        level="printer"
        values={draft}
        inherited={inherited}
        onChange={(values: OwnValues) => {
          setDraft(values);
          setState('idle');
        }}
      />
      <MaintenanceGroup>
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
      </MaintenanceGroup>
      <FieldGroup
        legend={t`Light settings`}
        description={t`For this printer’s lights; an empty value follows its profile, its model or the farm.`}
      >
        <LightSettingsFields
          level="printer"
          values={draft}
          inherited={inherited}
          onChange={(key, value) => {
            setDraft((previous) => ({ ...previous, [key]: value }));
            setState('idle');
          }}
        />
      </FieldGroup>
    </SettingsForm>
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
 * The printer's own cooling time, offline delay and bed level check (`PUT /api/printers/{id}/settings`);
 * an empty field uses its profile's value, else its model's, else the farm's (spec 9.4b).
 */
export function PrinterOwnSettings({
  printerId,
  availability,
  profileId = null,
  cameras = [],
}: {
  printerId: string;
  /** Whether the printer has a bed probe and a `bed_mesh` section (bed level spec 10.1). */
  availability: BedLevelAvailability;
  /** The printer's profile, whose model's lights it inherits. */
  profileId?: string | null;
  /** The names of the printer's cameras, for the lights that shine for one of them. */
  cameras?: readonly string[];
}) {
  const api = useApi();
  const me = useMe().data;
  const levels = useQuery(printerSettingsQuery(api, printerId));
  return (
    <Section title={<Trans>Own settings</Trans>}>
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
          <OwnSettingsForm printerId={printerId} levels={levels.data} availability={availability} />
          <PrinterPathLine printerId={printerId} profileId={profileId} />
          {me != null && can(me, 'lights.manage') && (
            <PrinterLights
              printerId={printerId}
              profileId={profileId}
              cameras={cameras}
              levels={levels.data}
            />
          )}
        </>
      )}
    </Section>
  );
}
