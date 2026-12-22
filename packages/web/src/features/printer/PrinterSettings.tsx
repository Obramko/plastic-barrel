import {
  Archive,
  ArrowLeft,
  type CarbonIconType,
  CheckmarkFilled,
  CheckmarkOutline,
  InProgress,
  Misuse,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { sensorHead } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import {
  errorMessage,
  type PrinterConnection,
  type PrinterModel,
  type PrinterProfile,
  type PrinterView,
  useApi,
} from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { printerSettingsKey } from '../../app/ownSettings.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import {
  connectionKey,
  connectionQuery,
  isForbidden,
  PRINTERS_KEY,
  printersQuery,
} from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Section } from '../../ui/Section.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { ArchiveDialog } from '../archive/ArchiveDialog.tsx';
import { splitTags, useBaseUrlRule } from '../farm/AddPrinterDialog.tsx';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { PRINTER_FILES_KEY } from '../files/queries.ts';
import { PrinterPower } from '../power/PrinterPower.tsx';
import { type OwnSettingsPart, PrinterOwnSettings } from './PrinterOwnSettings.tsx';
import { PrinterPhotoSection } from './PrinterPhotoSection.tsx';
import type { SettingsOrigin } from './settingsOrigin.ts';

type PrinterSection = 'general' | 'connection' | OwnSettingsPart | 'power' | 'cameras' | 'archive';

const OWN_PARTS: readonly string[] = [
  'scheduler',
  'own',
  'maintenance',
  'quirks',
  'service',
  'lights',
] satisfies OwnSettingsPart[];

const NO_PROFILE = 'none';
const OWN_FOLDER = 'own';

/**
 * The farm's profiles as choices, by model and then by name, after "No profile". Copy and mirror
 * profiles are left out, as a printer's own profile is single (IDEX spec 3.3), unless the printer
 * has one already.
 */
function useProfileOptions(
  models: PrinterModel[],
  profiles: PrinterProfile[],
  current: string,
): { id: string; label: string }[] {
  const { t } = useLingui();
  const byId = new Map(models.map((model) => [model.id, model]));
  const sorted = profiles
    .filter((profile) => profile.mode === 'single' || profile.id === current)
    .map((profile) => ({ profile, model: byId.get(profile.modelId) }))
    .sort(
      (a, b) =>
        (a.model?.vendor ?? '').localeCompare(b.model?.vendor ?? '') ||
        (a.model?.name ?? '').localeCompare(b.model?.name ?? '') ||
        a.profile.name.localeCompare(b.profile.name),
    );
  return [
    { id: NO_PROFILE, label: t`No profile` },
    ...sorted.map(({ profile, model }) => ({
      id: profile.id,
      // Imported profiles carry the model in their name; one entered by hand may not.
      label:
        model === undefined || profile.name.startsWith(model.name)
          ? profile.name
          : `${model.name} · ${profile.name}`,
    })),
  ];
}

/**
 * What a single profile also prints (IDEX spec 10.2): the copy and mirror profiles of its model with
 * the same nozzle, said in one line; null without them.
 */
function useAlsoPrints(profiles: PrinterProfile[], profileId: string): string | null {
  const { t } = useLingui();
  const own = profiles.find((profile) => profile.id === profileId);
  if (own === undefined || own.mode !== 'single') return null;
  const modes = new Set(
    profiles
      .filter(
        (profile) =>
          profile.mode !== 'single' &&
          profile.modelId === own.modelId &&
          profile.variant === own.variant &&
          profile.nozzleDiameters.join() === own.nozzleDiameters.join(),
      )
      .map((profile) => profile.mode),
  );
  if (modes.has('copy') && modes.has('mirror'))
    return t`Also prints copy and mirror plates of this model.`;
  if (modes.has('copy')) return t`Also prints copy plates of this model.`;
  if (modes.has('mirror')) return t`Also prints mirror plates of this model.`;
  return null;
}

function useCapabilityNames(): Record<string, string> {
  const { t } = useLingui();
  return {
    status: t`Live status`,
    heater_power: t`Heater power`,
    console_respond: t`Console messages`,
    exclude_object: t`Exclude object`,
    webcams: t`Webcam`,
    spoolman: t`Spoolman`,
    filament_sensor: t`Filament sensor`,
    filament_motion_sensor: t`Filament motion sensor`,
  };
}

interface Look {
  label: string;
  icon: CarbonIconType;
  tone: string;
}

function useConnectionLooks() {
  const { t } = useLingui();
  const connection: Record<string, Look> = {
    online: { label: t`online`, icon: CheckmarkFilled, tone: 'text-done' },
    connecting: { label: t`connecting`, icon: InProgress, tone: 'text-check' },
    unreachable: { label: t`does not answer`, icon: Misuse, tone: 'text-err' },
    auth_failed: { label: t`refused the API key`, icon: Misuse, tone: 'text-err' },
  };
  const klippy: Record<string, string> = {
    ready: t`ready`,
    startup: t`starting`,
    shutdown: t`shut down`,
    error: t`error`,
    disconnected: t`not connected`,
  };
  return {
    connection: (state: string): Look =>
      connection[state] ?? { label: state, icon: Misuse, tone: 'text-muted' },
    klippy: (state: string | null) => (state === null ? '—' : (klippy[state] ?? state)),
  };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  );
}

/** How the core reaches the printer right now, and what the printer says it can do. */
function ConnectionFacts({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const looks = useConnectionLooks();
  const capabilityNames = useCapabilityNames();
  const { connection, klippy } = printer.snapshot;
  const look = looks.connection(connection);
  const known = Object.keys(capabilityNames);
  const extra = printer.capabilities.filter((capability) => !known.includes(capability));

  return (
    <>
      <Section title={t`Connection`}>
        <div className="flex max-w-md flex-col gap-1">
          <Row label={t`Moonraker`}>
            <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
          </Row>
          <Row label={t`Klipper`}>{looks.klippy(klippy)}</Row>
        </div>
      </Section>
      <Section title={t`What it can do`}>
        {connection === 'online' ? (
          <ul className="m-0 grid list-none gap-x-6 p-0 desk:grid-cols-2">
            {[...known, ...extra].map((capability) => {
              const has = printer.capabilities.includes(capability);
              return (
                <li key={capability} className="flex min-h-8 items-center gap-2">
                  {has ? (
                    <CheckmarkOutline size={16} aria-hidden="true" className="text-done" />
                  ) : (
                    <Misuse size={16} aria-hidden="true" className="text-faint" />
                  )}
                  <span className={has ? '' : 'text-muted'}>
                    {capabilityNames[capability] ?? capability}
                  </span>
                  <span className="sr-only">{has ? t`supported` : t`not supported`}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="m-0 text-muted">
            <Trans>The printer reports what it can do once it is online.</Trans>
          </p>
        )}
      </Section>
    </>
  );
}

/** Which printer's `gcodes` folder this one uses; one that others use keeps its own. */
function FilesFolderField({
  printer,
  printers,
  value,
  onChange,
}: {
  printer: PrinterView;
  printers: PrinterView[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useLingui();
  const sharers = printers.filter((other) => other.filesFromPrinterId === printer.id);
  if (sharers.length > 0) {
    const names = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      sharers.map((sharer) => sharer.name),
    );
    return (
      <div className="flex flex-col gap-1.5">
        <span className="font-semibold text-heading text-text">
          <Trans>Files folder</Trans>
        </span>
        <p className="m-0 max-w-prose">
          {t`This printer’s folder is shared: the same files are on ${names}. Give them folders of their own before you change it here.`}
        </p>
      </div>
    );
  }
  const owners = printers.filter(
    (other) => other.id !== printer.id && other.filesFromPrinterId === null,
  );
  return (
    <Select
      label={t`Files folder`}
      options={[
        { id: OWN_FOLDER, label: t`Its own folder` },
        ...owners.map(({ id, name }) => ({ id, label: t`Folder of ${name}` })),
      ]}
      value={value}
      onChange={onChange}
      className="flex-wrap"
      description={t`Printers on one computer can share a gcodes folder: a file then goes there once and counts for all of them.`}
    />
  );
}

const WHOLE_PRINTER = 'printer';

/**
 * Which head each filament sensor of a printer with several watches (untracked filament per head
 * design 11.1). Klipper does not say, so a person does.
 */
function SensorHeadFields({
  printer,
  value,
  onChange,
}: {
  printer: PrinterView;
  value: Record<string, number>;
  onChange: (value: Record<string, number>) => void;
}) {
  const { t } = useLingui();
  const heads = printer.tools ?? [];
  const sensors = printer.snapshot.filamentSensors;
  if (heads.length < 2 || sensors.length === 0) return null;
  const options = [
    { id: WHOLE_PRINTER, label: t`Whole printer` },
    ...heads.map(({ tool }) => ({ id: String(tool), label: `T${tool}` })),
  ];
  return (
    <FieldGroup
      legend={t`Filament sensors`}
      description={t`Say which head each sensor watches. When the sensor of T1 sees no filament, only plates that print with T1 wait. A sensor of the whole printer stops every plate.`}
    >
      {sensors.map(({ name }) => (
        <SegmentedControl
          key={name}
          label={name}
          options={options}
          value={String(sensorHead({ tools: heads, sensorTools: value }, name) ?? WHOLE_PRINTER)}
          onChange={(head) => {
            const { [name]: _, ...others } = value;
            onChange(head === WHOLE_PRINTER ? others : { ...others, [name]: Number(head) });
          }}
        />
      ))}
    </FieldGroup>
  );
}

/** Whether two choices of heads for the sensors are the same. */
function sameHeads(a: Record<string, number>, b: Record<string, number>): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
}

/**
 * Name, tags, profile, files folder, sensors, Moonraker address and API key, in one form over two sections
 * with one save. Only what changed about the profile, the folder and the connection is sent.
 */
function DetailsForm({
  section,
  printer,
  printers,
  connection,
  models,
  profiles,
}: {
  section: PrinterSection;
  printer: PrinterView;
  /** The farm's printers, to choose whose folder this one uses. */
  printers: PrinterView[];
  /** Null when the connection could not be loaded: then only the name and tags change. */
  connection: PrinterConnection | null;
  models: PrinterModel[];
  profiles: PrinterProfile[];
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const baseUrlRule = useBaseUrlRule();
  const [name, setName] = useState(printer.name);
  const [tags, setTags] = useState(printer.tags.join(', '));
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [profileId, setProfileId] = useState(printer.profileId ?? NO_PROFILE);
  const profileOptions = useProfileOptions(models, profiles, printer.profileId ?? NO_PROFILE);
  const alsoPrints = useAlsoPrints(profiles, profileId);
  const storedFolder = printer.filesFromPrinterId ?? OWN_FOLDER;
  // A choice lasts while the stored folder stays: archiving the owner elsewhere changes it.
  const [folderChoice, setFolderChoice] = useState({ from: storedFolder, to: storedFolder });
  const filesFrom = folderChoice.from === storedFolder ? folderChoice.to : storedFolder;
  const storedHeads = printer.sensorTools ?? {};
  const [sensorTools, setSensorTools] = useState(storedHeads);
  const headsChanged = !sameHeads(sensorTools, storedHeads);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const hasKey = connection?.hasApiKey === true;
  const formRef = useRef<HTMLFormElement>(null);
  const tagsChanged = splitTags(tags).join(',') !== printer.tags.join(',');
  const unsaved = useUnsavedChanges({
    isDirty:
      name.trim() !== printer.name ||
      tagsChanged ||
      profileId !== (printer.profileId ?? NO_PROFILE) ||
      filesFrom !== storedFolder ||
      headsChanged ||
      (connection !== null && baseUrl.trim() !== connection.baseUrl) ||
      apiKey !== '' ||
      removeKey,
    onSave: submit,
    formRef,
  });

  /** Sends the changes; resolves to whether the server took them. */
  async function submit(): Promise<boolean> {
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const { data, error: failure } = await api.PATCH('/api/printers/{id}', {
        params: { path: { id: printer.id } },
        body: {
          name: name.trim(),
          tags: splitTags(tags),
          ...(profileId !== (printer.profileId ?? NO_PROFILE)
            ? { profileId: profileId === NO_PROFILE ? null : profileId }
            : {}),
          ...(filesFrom !== storedFolder
            ? { filesFromPrinterId: filesFrom === OWN_FOLDER ? null : filesFrom }
            : {}),
          ...(headsChanged ? { sensorTools } : {}),
          ...(connection !== null && baseUrl.trim() !== connection.baseUrl
            ? { baseUrl: baseUrl.trim() }
            : {}),
          // An empty key field keeps the key the printer has.
          ...(removeKey ? { apiKey: null } : apiKey === '' ? {} : { apiKey }),
        },
      });
      if (data === undefined) {
        setError(
          errorMessage(failure) ?? t`The server did not accept the printer. Check the fields.`,
        );
        return false;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
      void queryClient.invalidateQueries({ queryKey: connectionKey(printer.id) });
      // A new profile may bring another model's settings.
      void queryClient.invalidateQueries({ queryKey: printerSettingsKey(printer.id) });
      // Another folder means other files and another path.
      void queryClient.invalidateQueries({ queryKey: PRINTER_FILES_KEY });
      void queryClient.invalidateQueries({ queryKey: ['printer-path', printer.id] });
      setApiKey('');
      setRemoveKey(false);
      setSaved(true);
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex max-w-lg flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div data-section="general" hidden={section !== 'general'} className="flex flex-col gap-4">
          <TextField
            label={t`Name`}
            name="name"
            isRequired
            maxLength={100}
            value={name}
            onChange={setName}
            validate={(value) => (value.trim() === '' ? t`Give the printer a name.` : null)}
          />
          <TextField
            label={t`Tags`}
            name="tags"
            autoComplete="off"
            description={t`Separate tags with commas, such as big-bed, 0.6-nozzle.`}
            value={tags}
            onChange={setTags}
          />
          <Select
            label={t`Profile`}
            options={profileOptions}
            value={profileId}
            onChange={setProfileId}
            className="flex-wrap"
            {...(alsoPrints === null ? {} : { description: alsoPrints })}
          />
          <FilesFolderField
            printer={printer}
            printers={printers}
            value={filesFrom}
            onChange={(to) => setFolderChoice({ from: storedFolder, to })}
          />
          <SensorHeadFields printer={printer} value={sensorTools} onChange={setSensorTools} />
        </div>
        {connection !== null && (
          <div
            data-section="connection"
            hidden={section !== 'connection'}
            className="flex flex-col gap-4"
          >
            <TextField
              label={t`Moonraker URL`}
              name="baseUrl"
              type="url"
              isRequired
              value={baseUrl}
              onChange={setBaseUrl}
              validate={baseUrlRule}
            />
            {!removeKey && (
              <TextField
                label={hasKey ? t`New API key` : t`API key`}
                name="apiKey"
                secret
                description={
                  hasKey
                    ? t`Leave empty to keep the current key.`
                    : t`Leave empty if Moonraker does not ask for one.`
                }
                value={apiKey}
                onChange={setApiKey}
              />
            )}
            {hasKey && (
              <Checkbox isSelected={removeKey} onChange={setRemoveKey}>
                <Trans>Remove the API key</Trans>
              </Checkbox>
            )}
          </div>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        {saved && (
          <Alert tone="info">
            <Trans>Saved.</Trans>
          </Alert>
        )}
        <div>
          <Button type="submit" variant="brass" isPending={pending} className="w-full desk:w-auto">
            <Trans>Save</Trans>
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

/**
 * Which of the printer's cameras its page shows, for everyone
 * (`PUT /api/printers/{id}/hidden-cameras`, `printers.operate`). A box saves as it changes; a
 * camera the printer adds later is shown until someone clears its box here.
 */
function CameraChoices({ printer, canOperate }: { printer: PrinterView; canOperate: boolean }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const stored = printer.hiddenCameras;
  const [local, setLocal] = useState<{ from: readonly string[]; hidden: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hidden = local !== null && local.from === stored ? local.hidden : stored;
  const cameras = printer.cameras.filter((camera) => camera.enabled);

  async function toggle(name: string, show: boolean) {
    const next = show ? hidden.filter((one) => one !== name) : [...hidden, name];
    setLocal({ from: stored, hidden: next });
    setError(null);
    try {
      const { data, error: failure } = await api.PUT('/api/printers/{id}/hidden-cameras', {
        params: { path: { id: printer.id } },
        body: { cameras: next },
      });
      if (data === undefined) {
        setLocal(null);
        setError(errorMessage(failure) ?? t`The server did not change the cameras.`);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
    } catch {
      setLocal(null);
      setError(t`Could not reach the server. Try again in a moment.`);
    }
  }

  return (
    <Section title={t`Cameras`}>
      {cameras.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>The printer lists no camera.</Trans>
        </p>
      ) : (
        <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
          <legend className="mb-1 p-0 text-muted">
            <Trans>Show on the printer page</Trans>
          </legend>
          {cameras.map((camera) => (
            <Checkbox
              key={camera.name}
              isSelected={!hidden.includes(camera.name)}
              isDisabled={!canOperate}
              onChange={(show) => void toggle(camera.name, show)}
            >
              {camera.name}
            </Checkbox>
          ))}
        </fieldset>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </Section>
  );
}

function ArchivePrinter({
  printer,
  from,
}: {
  printer: PrinterView;
  from: SettingsOrigin | undefined;
}) {
  const { t } = useLingui();
  const me = useMe().data;
  const [open, setOpen] = useState(false);

  return (
    <Section title={t`Archive`}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          The printer leaves the farm. Its history stays, and you can restore it from the archive.
        </Trans>
      </p>
      {me != null && can(me, 'printers.delete') && (
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            To delete a printer for good, archive it first. Its page in the archive has the delete
            button.
          </Trans>
        </p>
      )}
      <div>
        <Button onPress={() => setOpen(true)} className="w-full desk:w-auto">
          <Archive size={16} aria-hidden="true" />
          <Trans>Archive printer…</Trans>
        </Button>
      </div>
      <ArchiveDialog printer={printer} from={from} isOpen={open} onClose={() => setOpen(false)} />
    </Section>
  );
}

const BACK_LINK =
  'inline-flex min-h-11 items-center gap-1.5 self-start text-muted no-underline hover:text-text';

export interface PrinterSettingsProps {
  printerId: string;
  /** The page that opened the settings, where "Back" and archiving the printer return to. */
  from?: SettingsOrigin | undefined;
}

/**
 * The setup of one printer (`printers.manage`), away from the page watched while it prints, in
 * sections: name and tags, Moonraker address and API key, its own settings, which cameras its page
 * shows, how it is connected and what it can do, and archiving it (`printers.archive`). Every
 * section stays mounted, so what was typed in one survives a look at another.
 */
export function PrinterSettings({ printerId, from }: PrinterSettingsProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const canManage = me != null && can(me, 'printers.manage');
  const canView = me != null && can(me, 'printers.view');
  const canOperate = me != null && can(me, 'printers.operate');
  const canArchive = me != null && can(me, 'printers.archive');
  const printers = useQuery({
    ...printersQuery(api),
    enabled: canView && (canManage || canArchive),
  });
  const connection = useQuery({ ...connectionQuery(api, printerId), enabled: canManage });
  const models = useQuery({ ...modelsQuery(api), enabled: canView && canManage });
  const profiles = useQuery({ ...profilesQuery(api), enabled: canView && canManage });
  const printer = printers.data?.find((view) => view.id === printerId);
  const [section, setSection] = useState<PrinterSection>('general');

  /** A field that refuses a save may sit in a section that is not open; that one opens. */
  function openRefused(event: FormEvent) {
    const refused = (event.target as Element).closest<HTMLElement>('[data-section]');
    if (refused !== null) setSection(refused.dataset.section as PrinterSection);
  }

  const back = (name: string | null) =>
    from === 'farm-edit' ? (
      <Link to="/farm/edit" className={BACK_LINK}>
        <ArrowLeft size={16} aria-hidden="true" />
        <Trans>Back to editing the farm</Trans>
      </Link>
    ) : name === null ? (
      <Link to="/" className={BACK_LINK}>
        <ArrowLeft size={16} aria-hidden="true" />
        <Trans>Back to the farm</Trans>
      </Link>
    ) : (
      <Link to="/printers/$printerId" params={{ printerId }} className={BACK_LINK}>
        <ArrowLeft size={16} aria-hidden="true" />
        <Trans>Back to {name}</Trans>
      </Link>
    );

  if (!canManage && !canArchive) {
    return (
      <>
        {back(null)}
        <PageHeader title={t`Printer settings`} />
        <p className="m-0 text-muted">
          <Trans>Changing a printer needs the printers.manage permission.</Trans>
        </p>
      </>
    );
  }
  if (!canView || isForbidden(printers.error)) {
    return (
      <>
        {back(null)}
        <PageHeader title={t`Printer settings`} />
        <NoPrinterAccess />
      </>
    );
  }
  if (printer === undefined) {
    return (
      <>
        {back(null)}
        <PageHeader title={t`Printer settings`} />
        <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {printers.data !== undefined ? (
            <Trans>There is no such printer.</Trans>
          ) : printers.isError ? (
            <Trans>Could not load the printers.</Trans>
          ) : (
            <Trans>Loading the printer…</Trans>
          )}
        </p>
      </>
    );
  }

  const name = printer.name;
  if (!canManage) {
    return (
      <>
        {back(name)}
        <PageHeader title={t`${name} settings`} />
        <p className="m-0 text-muted">
          <Trans>Changing a printer needs the printers.manage permission.</Trans>
        </p>
        <ArchivePrinter printer={printer} from={from} />
      </>
    );
  }
  const inDetails = section === 'general' || section === 'connection';
  return (
    <>
      {back(name)}
      <PageHeader title={t`${name} settings`} />
      <SectionList
        label={t`Parts of the printer settings`}
        current={section}
        onChange={setSection}
        sections={[
          { id: 'general', label: t`General` },
          { id: 'connection', label: t`Connection` },
          { id: 'scheduler', label: t`Scheduler` },
          { id: 'own', label: t`Own settings` },
          { id: 'maintenance', label: t`Maintenance` },
          { id: 'quirks', label: t`Quirks` },
          { id: 'service', label: t`Service files` },
          { id: 'lights', label: t`Lights` },
          { id: 'power', label: t`Power` },
          { id: 'cameras', label: t`Cameras` },
          ...(canArchive ? [{ id: 'archive' as const, label: t`Archive` }] : []),
        ]}
      >
        <div className="flex min-w-0 flex-col gap-6" onInvalidCapture={openRefused}>
          <div hidden={!inDetails}>
            {(connection.data === undefined && !connection.isError) ||
            (profiles.data === undefined && !profiles.isError) ? (
              <p role="status" className="m-0 text-muted">
                <Trans>Loading the printer…</Trans>
              </p>
            ) : (
              <div className="flex flex-col gap-4">
                {connection.isError && section === 'connection' && (
                  <Alert tone="error">
                    <Trans>
                      Could not load the Moonraker address. The name and tags can still change.
                    </Trans>
                  </Alert>
                )}
                <DetailsForm
                  section={section}
                  printer={printer}
                  printers={printers.data ?? []}
                  connection={connection.data ?? null}
                  models={models.data ?? []}
                  profiles={profiles.data ?? []}
                />
              </div>
            )}
          </div>
          <div hidden={section !== 'general'}>
            <PrinterPhotoSection printer={printer} />
          </div>
          <div hidden={section !== 'connection'} className="flex flex-col gap-6">
            <ConnectionFacts printer={printer} />
          </div>
          <PrinterOwnSettings
            printerId={printer.id}
            availability={printer.bedLevel.availability}
            profileId={printer.profileId}
            cameras={printer.cameras.map((camera) => camera.name)}
            part={OWN_PARTS.includes(section) ? (section as OwnSettingsPart) : null}
          />
          <div hidden={section !== 'power'}>
            <PrinterPower printer={printer} />
          </div>
          <div hidden={section !== 'cameras'}>
            <CameraChoices printer={printer} canOperate={canOperate} />
          </div>
          {canArchive && (
            <div hidden={section !== 'archive'}>
              <ArchivePrinter printer={printer} from={from} />
            </div>
          )}
        </div>
      </SectionList>
    </>
  );
}
