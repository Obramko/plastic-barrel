import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import {
  type OwnSettingKey,
  type OwnValues,
  ownChanges,
  ownValues,
  type PrinterSettingLevels,
  printerSettingsKey,
  printerSettingsQuery,
} from '../../app/ownSettings.ts';
import { Section } from '../../ui/Section.tsx';
import { type InheritedValues, OwnSettingsFields } from '../settings/OwnSettingsFields.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';

/** What the printer uses while a field is empty: its model's value, else the farm's. */
function inheritedOf(levels: PrinterSettingLevels): InheritedValues {
  const inherited = (key: OwnSettingKey) => {
    const { model, farm } = levels[key];
    return model === null
      ? { value: farm, from: 'farm' as const }
      : { value: model, from: 'model' as const };
  };
  return { coolingMin: inherited('coolingMin'), offlineNotifyMin: inherited('offlineNotifyMin') };
}

function OwnSettingsForm({
  printerId,
  levels,
}: {
  printerId: string;
  levels: PrinterSettingLevels;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const stored = ownValues(levels, 'printer');
  const [draft, setDraft] = useState(stored);
  const [state, setState] = useState<SaveState>('idle');
  const changes = ownChanges(draft, stored);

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
        inherited={inheritedOf(levels)}
        onChange={(values: OwnValues) => {
          setDraft(values);
          setState('idle');
        }}
      />
    </SettingsForm>
  );
}

/**
 * The printer's own cooling time and offline delay (`PUT /api/printers/{id}/settings`); an empty
 * field uses its model's value, else the farm's (spec 9.4b).
 */
export function PrinterOwnSettings({ printerId }: { printerId: string }) {
  const api = useApi();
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
        <OwnSettingsForm printerId={printerId} levels={levels.data} />
      )}
    </Section>
  );
}
