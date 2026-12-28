import { Trans, useLingui } from '@lingui/react/macro';
import {
  checkPathPrefix,
  checkPathTemplate,
  checkThumbnailList,
  type FileBackend,
  type FillComputeAt,
  oneOffPath,
} from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type SettingsBody, useApi } from '../../app/api.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { oneOffFilesQuery } from '../files/queries.ts';
import { FILES_TAB_KEYS } from './farmSettingsKeys.ts';
import { OldVersionsFields } from './OldVersionsFields.tsx';
import { PlateNamePreview } from './PlateNamePreview.tsx';
import { PrinterSpaceFields } from './PrinterSpaceFields.tsx';
import { RepackPanel } from './RepackPanel.tsx';
import { REPACK_KEY } from './repackQuery.ts';
import { ServiceFilesSettings } from './ServiceFilesSettings.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds, useSettingTexts } from './texts.ts';

type FarmSettings = SettingsBody['farm'];
type Section =
  | 'paths'
  | 'new'
  | 'oneOff'
  | 'sending'
  | 'space'
  | 'service'
  | 'names'
  | 'storage'
  | 'versions'
  | 'compression'
  | 'backups'
  | 'fill';

const TOKENS = ['plate', 'version', 'customer', 'product', 'profile', 'material', 'date'];

export interface FilesSettingsProps {
  farm: FarmSettings;
}

/** A live preview of the template on a real plate (screens README 12). */
function PathPreview({ template, prefix }: { template: string; prefix: string }) {
  const api = useApi();
  const preview = useQuery({
    queryKey: ['printer-path-preview', template, prefix],
    enabled: checkPathTemplate(template) && checkPathPrefix(prefix),
    queryFn: async () => {
      const { data } = await api.POST('/api/printer-path/preview', { body: { template, prefix } });
      return data?.path ?? null;
    },
  });
  return (
    <section className="flex min-w-0 flex-col gap-1 rounded-control border border-rule border-dashed p-3">
      <h4 className="m-0 font-semibold text-body">
        <Trans>How it looks on a real plate</Trans>
      </h4>
      {preview.data != null ? (
        <code className="mono [overflow-wrap:anywhere]">{preview.data}</code>
      ) : (
        <p className="m-0 text-muted">
          <Trans>No path: the template cannot be saved.</Trans>
        </p>
      )}
    </section>
  );
}

/**
 * Where a one-off file lands on a printer, for the folder's description, cleaned as the server cleans
 * it: the newest one-off file of the farm, or a made-up name while there is none.
 */
function useOneOffExample(prefix: string, folder: string): string {
  const api = useApi();
  const newest = useQuery(oneOffFilesQuery(api)).data?.[0]?.originalName;
  return oneOffPath(prefix, folder, newest ?? 'Keychain cat.gcode', true);
}

/** One-off files (plain printing 6.1, 7.1): how long the farm keeps them and their folder on printers. */
function OneOffFields({
  keepDays,
  folder,
  prefix,
  onKeepDays,
  onFolder,
}: {
  keepDays: number;
  folder: string;
  prefix: string;
  onKeepDays: (days: number) => void;
  onFolder: (folder: string) => void;
}) {
  const { t } = useLingui();
  const example = useOneOffExample(prefix, folder);
  return (
    <>
      <NumberField
        label={t`Keep one-off files (days)`}
        value={keepDays}
        onChange={onKeepDays}
        {...bounds('oneOffKeepDays')}
        incrementLabel={t`A day more`}
        decrementLabel={t`A day less`}
        description={t`0 keeps one-off files until someone deletes them. 30 removes a file 30 days after its last print.`}
      />
      <TextField
        label={t`Folder for one-off files`}
        value={folder}
        onChange={onFolder}
        description={t`The folder on the printers for one-off files, such as ${example}.`}
      />
    </>
  );
}

/**
 * Farm settings, Files: paths, new files, sending, space on printers, service files, plate names,
 * filling beds, storage, old versions, compression, config backups.
 */
export function FilesSettings({ farm }: FilesSettingsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const queryClient = useQueryClient();
  const storageOptions = [
    { id: 'disk', label: texts.storageDisk },
    { id: 'database', label: texts.storageDatabase },
  ] satisfies SegmentedOption<FileBackend>[];
  const [section, setSection] = useState<Section>('paths');
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  const changes: Record<string, unknown> = {};
  for (const key of FILES_TAB_KEYS) {
    if (draft[key] !== farm[key]) changes[key] = draft[key];
  }
  // Tokens go in as values, since braces in a message mean a placeholder.
  const plateToken = '{plate}';
  const customerToken = '{customer}';
  const productToken = '{product}';
  const templateOk = checkPathTemplate(draft.printerPathTemplate);
  const prefixOk = checkPathPrefix(draft.printerPathPrefix);
  const thumbnailsOk = checkThumbnailList(draft.serviceThumbnails);

  async function submit(): Promise<boolean> {
    if (!templateOk || !prefixOk || !thumbnailsOk) return false;
    setState('pending');
    const result = await runSave(() => save.farm(changes as FarmSettingsChanges));
    setState(result);
    // What counts as out of line follows the saved settings.
    void queryClient.invalidateQueries({ queryKey: REPACK_KEY });
    return result === 'saved';
  }

  return (
    <SectionList
      label={t`Parts of the file settings`}
      current={section}
      onChange={setSection}
      sections={[
        { id: 'paths', label: t`Paths on printers` },
        { id: 'new', label: t`New files` },
        { id: 'oneOff', label: t`One-off files` },
        { id: 'sending', label: t`Sending to printers` },
        { id: 'space', label: t`Space on printers` },
        { id: 'service', label: t`Service files` },
        { id: 'names', label: t`Plate names` },
        { id: 'fill', label: t`Filling beds` },
        { id: 'storage', label: t`Storage` },
        { id: 'versions', label: t`Old versions` },
        { id: 'compression', label: t`Compression` },
        { id: 'backups', label: t`Configuration backups` },
      ]}
    >
      <SettingsForm
        label={t`File settings`}
        submitLabel={t`Save`}
        state={state}
        isDirty={Object.keys(changes).length > 0}
        onSave={submit}
        wide={section === 'service'}
      >
        {section === 'paths' && (
          <>
            <TextField
              label={t`Path template`}
              value={draft.printerPathTemplate}
              onChange={(value) => set('printerPathTemplate', value)}
              description={t`A slash makes a folder. The manager adds .gcode.`}
              errorMessage={
                templateOk
                  ? null
                  : t`This gives no file name. Add ${plateToken} or another token after the last slash.`
              }
            />
            <div className="flex flex-wrap gap-2">
              {TOKENS.map((token) => (
                <Button
                  key={token}
                  variant="plain"
                  onPress={() =>
                    set('printerPathTemplate', `${draft.printerPathTemplate}{${token}}`)
                  }
                >
                  <code className="mono">{`{${token}}`}</code>
                </Button>
              ))}
            </div>
            <PathPreview template={draft.printerPathTemplate} prefix={draft.printerPathPrefix} />
            <TextField
              label={t`Path prefix`}
              value={draft.printerPathPrefix}
              onChange={(value) => set('printerPathPrefix', value)}
              description={t`Folders in front of every path. A model, profile or printer can set its own.`}
              errorMessage={
                prefixOk ? null : t`A prefix is folders under gcodes, without a leading slash.`
              }
            />
            <TextField
              label={t`Shared folder`}
              value={draft.sharedFolderName}
              onChange={(value) => set('sharedFolderName', value)}
              description={t`What ${customerToken} and ${productToken} become when a plate belongs to several or none.`}
            />
            <Alert tone="info">
              <Trans>
                A change applies to files sent from now on. Files already on printers keep their
                paths, and the manager still knows them.
              </Trans>
            </Alert>
          </>
        )}
        {section === 'new' && (
          <>
            <Switch
              isSelected={draft.plateAutoVersion === 'on'}
              onChange={(on) => set('plateAutoVersion', on ? 'on' : 'off')}
            >
              <Trans>Make a new version by itself when a re-sliced file matches its plate</Trans>
            </Switch>
            <NumberField
              label={t`Largest file (MiB)`}
              value={draft.gcodeMaxMiB}
              onChange={(value) => value !== null && set('gcodeMaxMiB', value)}
              {...bounds('gcodeMaxMiB')}
              labelAside={<SettingLevels setting="gcodeMaxMiB" editing="farm" />}
              incrementLabel={t`A mebibyte more`}
              decrementLabel={t`A mebibyte less`}
            />
            <NumberField
              label={t`Largest slicer project (MiB)`}
              value={draft.projectMaxMiB}
              onChange={(value) => value !== null && set('projectMaxMiB', value)}
              {...bounds('projectMaxMiB')}
              labelAside={<SettingLevels setting="projectMaxMiB" editing="farm" />}
              incrementLabel={t`A mebibyte more`}
              decrementLabel={t`A mebibyte less`}
            />
          </>
        )}
        {section === 'oneOff' && (
          <OneOffFields
            keepDays={draft.oneOffKeepDays}
            folder={draft.oneOffFolderName}
            prefix={draft.printerPathPrefix}
            onKeepDays={(days) => set('oneOffKeepDays', days)}
            onFolder={(folder) => set('oneOffFolderName', folder)}
          />
        )}
        {section === 'space' && (
          <PrinterSpaceFields
            level="farm"
            values={draft}
            inherited={null}
            onChange={(changes) => {
              // The farm has no one to inherit from, so its values are never null.
              setDraft((previous) => ({ ...previous, ...(changes as Partial<FarmSettings>) }));
              setState('idle');
            }}
          />
        )}
        {section === 'service' && (
          <ServiceFilesSettings
            level="farm"
            values={draft}
            inherited={null}
            language={farm.language ?? 'en'}
            onChange={(changes) => {
              // The farm has no one to inherit from, so its values are never null.
              setDraft((previous) => ({ ...previous, ...(changes as Partial<FarmSettings>) }));
              setState('idle');
            }}
          />
        )}
        {section === 'names' && (
          <>
            <fieldset className="m-0 flex flex-col border-0 p-0">
              <legend className="p-0 font-semibold">{t`What automatic names carry`}</legend>
              {(
                [
                  ['plateNameModel', t`Printer model`],
                  ['plateNameProfile', t`Printer profile`],
                  ['plateNameNozzle', t`Nozzle diameter`],
                  ['plateNameNozzleType', t`Nozzle type`],
                  ['plateNameFilament', t`Filament type`],
                ] as const
              ).map(([key, label]) => (
                <Checkbox
                  key={key}
                  isSelected={draft[key] === 'on'}
                  onChange={(on) => set(key, on ? 'on' : 'off')}
                >
                  {label}
                </Checkbox>
              ))}
            </fieldset>
            <PlateNamePreview
              ticks={{
                model: draft.plateNameModel === 'on',
                profile: draft.plateNameProfile === 'on',
                nozzle: draft.plateNameNozzle === 'on',
                nozzleType: draft.plateNameNozzleType === 'on',
                filament: draft.plateNameFilament === 'on',
              }}
            />
            <Alert tone="info">
              <Trans>
                This sets the ticks in “Link the file” and “Rename the plate”. Plates that exist
                keep their names.
              </Trans>
            </Alert>
          </>
        )}
        {section === 'fill' && (
          <ChoiceCards<FillComputeAt>
            label={t`Where “Fill the bed” computes`}
            labelAside={<SettingLevels setting="fillComputeAt" editing="farm" />}
            value={draft.fillComputeAt}
            onChange={(value) => set('fillComputeAt', value)}
            options={[
              {
                id: 'choose',
                label: t`Let people choose`,
                description: t`The page asks, and each device remembers the last choice.`,
              },
              {
                id: 'browser',
                label: t`Always in the browser`,
                description: t`The server does no work for it. The page must stay open, and a phone takes longer.`,
              },
              {
                id: 'server',
                label: t`Always on the server`,
                description: t`The page can be closed, and the beds wait for a week. The server does one search at a time, after everything else it has to do.`,
              },
            ]}
          />
        )}
        {section === 'sending' && (
          <>
            <Switch
              isSelected={draft.filesAutoDistribute === 'on'}
              onChange={(on) => set('filesAutoDistribute', on ? 'on' : 'off')}
            >
              <Trans>Send every new version to the printers by itself</Trans>
            </Switch>
            <p className="m-0 max-w-prose text-meta text-muted">
              <Trans>
                It goes to every working printer of the plate’s profile, as if someone pressed
                “Distribute to printers”.
              </Trans>
            </p>
            <NumberField
              label={t`Files sent to printers at the same time`}
              value={draft.printerUploadConcurrency}
              onChange={(value) => value !== null && set('printerUploadConcurrency', value)}
              {...bounds('printerUploadConcurrency')}
              labelAside={<SettingLevels setting="printerUploadConcurrency" editing="farm" />}
              incrementLabel={t`A file more`}
              decrementLabel={t`A file less`}
            />
          </>
        )}
        {section === 'storage' && (
          <FieldGroup legend={texts.storageLegend} description={texts.storageBackendHelp}>
            <SegmentedControl<FileBackend>
              label={t`Where sliced files are kept`}
              layout="stacked"
              value={draft.fileBackendGcode as FileBackend}
              onChange={(value) => set('fileBackendGcode', value)}
              options={storageOptions}
              labelAside={<SettingLevels setting="fileBackendGcode" editing="farm" />}
            />
            <SegmentedControl<FileBackend>
              label={texts.storageImageLabel}
              layout="stacked"
              value={draft.fileBackendImage as FileBackend}
              onChange={(value) => set('fileBackendImage', value)}
              options={storageOptions}
              labelAside={<SettingLevels setting="fileBackendImage" editing="farm" />}
            />
            <SegmentedControl<FileBackend>
              label={texts.storageConfigLabel}
              layout="stacked"
              value={draft.fileBackendConfig as FileBackend}
              onChange={(value) => set('fileBackendConfig', value)}
              options={storageOptions}
              labelAside={<SettingLevels setting="fileBackendConfig" editing="farm" />}
            />
            <NumberField
              label={texts.storageReserveLabel}
              value={draft.fileReserveMiB}
              onChange={(value) => value !== null && set('fileReserveMiB', value)}
              {...bounds('fileReserveMiB')}
              labelAside={<SettingLevels setting="fileReserveMiB" editing="farm" />}
              incrementLabel={t`One MiB more`}
              decrementLabel={t`One MiB less`}
              description={texts.storageReserveHelp}
            />
          </FieldGroup>
        )}
        {section === 'versions' && (
          <OldVersionsFields
            values={draft}
            onChange={(changes) => {
              setDraft((previous) => ({ ...previous, ...changes }));
              setState('idle');
            }}
          />
        )}
        {section === 'compression' && (
          <FieldGroup legend={t`Compression`}>
            <Switch
              isSelected={draft.gcodeCompress === 'on'}
              onChange={(on) => set('gcodeCompress', on ? 'on' : 'off')}
            >
              <Trans>Compress sliced files</Trans>
            </Switch>
            <p className="m-0 max-w-prose text-meta text-muted">
              <Trans>Printers still get plain gcode. This applies to new files.</Trans>
            </p>
            {draft.gcodeCompress === 'on' && (
              <NumberField
                label={t`Compression level, 1 to 19`}
                value={draft.gcodeCompressLevel}
                onChange={(value) => value !== null && set('gcodeCompressLevel', value)}
                {...bounds('gcodeCompressLevel')}
                labelAside={<SettingLevels setting="gcodeCompressLevel" editing="farm" />}
                incrementLabel={t`A level more`}
                decrementLabel={t`A level less`}
                description={t`A higher level saves more disk and takes longer to store a file.`}
              />
            )}
          </FieldGroup>
        )}
        {section === 'backups' && (
          <FieldGroup legend={t`Configuration backups`}>
            <NumberField
              label={texts.backupIntervalLabel}
              value={draft.configBackupIntervalH}
              onChange={(value) => value !== null && set('configBackupIntervalH', value)}
              {...bounds('configBackupIntervalH')}
              labelAside={<SettingLevels setting="configBackupIntervalH" editing="farm" />}
              incrementLabel={t`An hour more`}
              decrementLabel={t`An hour less`}
              description={texts.backupIntervalHelp}
            />
            <NumberField
              label={texts.backupKeepLabel}
              value={draft.configBackupKeepVersions}
              onChange={(value) => value !== null && set('configBackupKeepVersions', value)}
              {...bounds('configBackupKeepVersions')}
              labelAside={<SettingLevels setting="configBackupKeepVersions" editing="farm" />}
              incrementLabel={t`One version more`}
              decrementLabel={t`One version less`}
              description={texts.backupKeepHelp}
            />
          </FieldGroup>
        )}
      </SettingsForm>
      {section === 'compression' && <RepackPanel />}
    </SectionList>
  );
}
