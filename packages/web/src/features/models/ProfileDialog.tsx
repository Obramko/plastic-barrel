import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type PrinterModel, type PrinterProfile, useApi } from '../../app/api.ts';
import { PROFILES_KEY } from '../../app/models.ts';
import {
  inheritedValues,
  ownChanges,
  ownValues,
  type ProfileSettingLevels,
  profileSettingsKey,
  profileSettingsQuery,
  takesUtf8,
} from '../../app/ownSettings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { PresetField } from '../../ui/PresetField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { BedLevelSettings } from '../settings/BedLevelSettings.tsx';
import { LightSettingsFields } from '../settings/LightSettingsFields.tsx';
import { followsOf } from '../settings/lightDraft.ts';
import { OwnerMaintenance } from '../settings/MaintenanceSettings.tsx';
import { OwnSettingsFields } from '../settings/OwnSettingsFields.tsx';
import { QuirksSettings } from '../settings/QuirksSettings.tsx';
import {
  ServiceFilesSettings,
  serviceSizesRefused,
  useFarmLanguage,
} from '../settings/ServiceFilesSettings.tsx';
import { type BedDraft, bedOf, draftOf } from './bedDraft.ts';
import { EditTabs, type EditTabsHandle } from './EditTabs.tsx';
import { LightsBlock } from './LightsBlock.tsx';
import { BedFields } from './ModelDialog.tsx';
import { useModeNames } from './profileModes.ts';

/** "0.4, 0.4" as diameters, or null when one of them is not a size. */
function diameters(text: string): number[] | null {
  const values = text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .map(Number);
  return values.every((value) => Number.isFinite(value) && value > 0 && value <= 10)
    ? values
    : null;
}

const optional = (text: string) => (text.trim() === '' ? null : text.trim());

/** The usual nozzle sizes of filament printers, in millimetres. */
const DIAMETERS = ['0.2', '0.4', '0.6', '0.8'].map((value) => ({ value, label: value }));

/** The dialects a slicer writes for the firmwares farms run most, by the slicer's own names. */
const FLAVOURS = [
  { value: 'klipper', label: 'Klipper' },
  { value: 'marlin2', label: 'Marlin 2' },
  { value: 'marlin', label: 'Marlin' },
];

/**
 * The name a profile gets from its model and nozzle: "Mittens 0.8HF" by the variant, or by the
 * diameters when there is no variant.
 */
function titleOf(modelName: string, variant: string, nozzles: string): string {
  const nozzle = variant.trim() === '' ? nozzles.trim() : variant.trim();
  return nozzle === '' ? modelName : `${modelName} ${nozzle}`;
}

function ProfileForm({
  model,
  profile,
  levels,
  title,
  onDone,
}: {
  model: PrinterModel;
  profile: PrinterProfile | null;
  /** The profile's settings at each level; null for a new profile, which has no printers yet. */
  levels: ProfileSettingLevels | null;
  /** The dialog's title, which names the tabs of an existing profile. */
  title: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const language = useFarmLanguage();
  const firstVariant = model.variants[0] ?? '';
  const [variant, setVariant] = useState(profile?.variant ?? firstVariant);
  const [nozzles, setNozzles] = useState(
    (profile?.nozzleDiameters ?? (Number(firstVariant) > 0 ? [Number(firstVariant)] : [])).join(
      ', ',
    ),
  );
  const [name, setName] = useState(profile?.name ?? titleOf(model.name, variant, nozzles));
  /** Whether the name still follows the nozzle: until it is typed, or for a name made that way. */
  const [nameFollows, setNameFollows] = useState(
    profile === null || profile.name === titleOf(model.name, variant, nozzles),
  );
  const changeNozzle = (nextVariant: string, nextNozzles: string) => {
    setVariant(nextVariant);
    setNozzles(nextNozzles);
    if (nameFollows) setName(titleOf(model.name, nextVariant, nextNozzles));
  };
  const modeNames = useModeNames();
  const [mode, setMode] = useState<PrinterProfile['mode']>(profile?.mode ?? 'single');
  const [nozzleType, setNozzleType] = useState(profile?.nozzleType ?? '');
  const [flavor, setFlavor] = useState(profile?.gcodeFlavor ?? '');
  const [ownBed, setOwnBed] = useState(profile?.bed != null);
  const [bed, setBed] = useState<BedDraft>(draftOf(profile?.bed ?? model.bed));
  const [bedTouched, setBedTouched] = useState(false);
  const storedOwn = levels === null ? null : ownValues(levels, 'profile');
  const [own, setOwn] = useState(storedOwn);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = { variant, nozzles, name, mode, nozzleType, flavor, ownBed, bed, own };
  const [loaded] = useState(() => values);
  const formRef = useRef<HTMLFormElement>(null);
  const tabs = useRef<EditTabsHandle>(null);
  const unsaved = useUnsavedChanges({ isDirty: differs(values, loaded), onSave: save, formRef });

  /** Adds or changes the profile; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    // The sizes field says what is wrong with its value; nothing goes to the server until it is fixed.
    if (own !== null && serviceSizesRefused(own)) {
      tabs.current?.show('service');
      return false;
    }
    const sizes = diameters(nozzles);
    if (sizes === null) {
      setError(t`Write each nozzle diameter in millimetres, such as 0.4.`);
      return false;
    }
    setPending(true);
    setError(null);
    const hadBed = profile?.bed != null;
    // An imported outline stays unless its size was changed here.
    const bedChange = !ownBed
      ? hadBed
        ? { bed: null }
        : {}
      : bedTouched || !hadBed
        ? { bed: bedOf(bed) }
        : {};
    const body = {
      name: name.trim(),
      variant: optional(variant),
      nozzleDiameters: sizes,
      nozzleType: optional(nozzleType),
      gcodeFlavor: optional(flavor),
      // An unchanged mode is not sent, so a profile with plates can still change its other fields.
      ...(profile?.mode === mode ? {} : { mode }),
      ...bedChange,
    };
    try {
      const { data, error: failure } =
        profile === null
          ? await api.POST('/api/printer-profiles', { body: { ...body, modelId: model.id } })
          : await api.PATCH('/api/printer-profiles/{id}', {
              params: { path: { id: profile.id } },
              body,
            });
      if (data === undefined) {
        setError(
          errorMessage(failure) ?? t`The server did not accept the profile. Check the fields.`,
        );
        return false;
      }
      const changes = own === null || storedOwn === null ? {} : ownChanges(own, storedOwn);
      if (profile !== null && Object.keys(changes).length > 0) {
        const { data: saved, error: refused } = await api.PUT(
          '/api/printer-profiles/{id}/settings',
          { params: { path: { id: profile.id } }, body: changes },
        );
        if (saved === undefined) {
          setError(
            errorMessage(refused) ??
              t`The server did not accept the own settings. Check the fields.`,
          );
          return false;
        }
        queryClient.setQueryData(profileSettingsKey(profile.id), saved);
      }
      await queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  const identity = (
    <>
      <TextField
        label={t`Name`}
        isRequired
        maxLength={100}
        value={name}
        onChange={(next) => {
          setName(next);
          setNameFollows(false);
        }}
        validate={(value) => (value.trim() === '' ? t`Give the profile a name.` : null)}
      />
      <PresetField
        label={t`Nozzle variant`}
        customLabel={t`Custom nozzle variant`}
        isOptional
        presets={[...new Set(model.variants)].map((value) => ({ value, label: value }))}
        description={t`As the slicer names it, such as 0.4 or 0.8HF.`}
        maxLength={20}
        value={variant}
        onChange={(next) => changeNozzle(next, nozzles)}
      />
      <PresetField
        label={t`Nozzle diameter, mm`}
        customLabel={t`Custom nozzle diameter, mm`}
        isOptional
        presets={DIAMETERS}
        description={t`One per extruder, separated with commas.`}
        value={nozzles}
        onChange={(next) => changeNozzle(variant, next)}
      />
      <SegmentedControl
        label={t`Mode`}
        layout="stacked"
        options={(['single', 'copy', 'mirror'] as const).map((id) => ({
          id,
          label: modeNames[id],
        }))}
        value={mode}
        onChange={setMode}
        description={t`Copy and mirror are for a printer with two independent heads that print at once. A printer’s own profile is single; it prints the copy and mirror profiles of its nozzle too.`}
      />
      <PresetField
        label={t`Nozzle type`}
        customLabel={t`Custom nozzle type`}
        isOptional
        presets={[
          { value: 'brass', label: t`Brass` },
          { value: 'hardened_steel', label: t`Hardened steel` },
          { value: 'stainless_steel', label: t`Stainless steel` },
        ]}
        description={t`As the slicer names it. Choose None when it does not matter.`}
        maxLength={64}
        value={nozzleType}
        onChange={setNozzleType}
      />
      <PresetField
        label={t`G-code flavour`}
        customLabel={t`Custom G-code flavour`}
        isOptional
        presets={FLAVOURS}
        description={t`As the slicer names it, such as reprapfirmware.`}
        maxLength={64}
        value={flavor}
        onChange={setFlavor}
      />
    </>
  );
  const bedFields = (
    <>
      <Checkbox isSelected={ownBed} onChange={setOwnBed}>
        <Trans>This nozzle has its own bed size</Trans>
      </Checkbox>
      {ownBed && (
        <BedFields
          draft={bed}
          onChange={(next) => {
            setBed(next);
            setBedTouched(true);
          }}
        />
      )}
    </>
  );
  const buttons = (
    <div data-wide className="flex flex-wrap justify-end gap-2">
      <Button onPress={() => unsaved.confirmLeave(onDone)}>
        <Trans>Cancel</Trans>
      </Button>
      <Button type="submit" variant="brass" isPending={pending}>
        {profile === null ? <Trans>Add profile</Trans> : <Trans>Save</Trans>}
      </Button>
    </div>
  );
  const alert = error !== null && <Alert tone="error">{error}</Alert>;

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4 [&>:not([data-wide])]:max-w-108"
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
        }}
      >
        {profile === null || own === null || levels === null ? (
          <>
            {identity}
            {bedFields}
            {alert}
            {buttons}
          </>
        ) : (
          <div data-wide>
            <EditTabs
              ref={tabs}
              label={title}
              mainLabel={t`Profile`}
              main={
                <div className="grid items-start gap-x-8 gap-y-4 desk:grid-cols-2">
                  {identity}
                  <div className="flex flex-col gap-4 desk:col-span-2">{bedFields}</div>
                  <div className="desk:col-span-2">
                    <FieldGroup
                      legend={t`Own settings`}
                      description={t`For every printer with this profile; a printer can still set its own.`}
                    >
                      <OwnSettingsFields
                        level="profile"
                        values={own}
                        inherited={inheritedValues(levels, 'profile')}
                        onChange={setOwn}
                      />
                    </FieldGroup>
                  </div>
                </div>
              }
              maintenance={
                <div className="flex flex-col gap-6">
                  <BedLevelSettings
                    level="profile"
                    values={own}
                    inherited={inheritedValues(levels, 'profile')}
                    onChange={(key, value) => setOwn({ ...own, [key]: value })}
                  />
                  <OwnerMaintenance
                    owner={{ kind: 'profile', id: profile?.id ?? '' }}
                    name={name}
                    values={own}
                    inherited={inheritedValues(levels, 'profile')}
                    onChange={(key, value) => setOwn({ ...own, [key]: value })}
                  />
                </div>
              }
              quirks={
                <QuirksSettings
                  level="profile"
                  values={own}
                  inherited={inheritedValues(levels, 'profile')}
                  onChange={(key, value) => setOwn({ ...own, [key]: value })}
                />
              }
              service={
                <ServiceFilesSettings
                  level="profile"
                  values={own}
                  inherited={inheritedValues(levels, 'profile')}
                  language={language}
                  utf8={takesUtf8(own, inheritedValues(levels, 'profile'))}
                  withoutTitle
                  onChange={(changes) => setOwn({ ...own, ...changes })}
                />
              }
              lights={
                <>
                  <FieldGroup
                    legend={t`Light settings`}
                    description={t`For the lights of every printer with this profile; a printer can still set its own.`}
                  >
                    <LightSettingsFields
                      level="profile"
                      values={own}
                      inherited={inheritedValues(levels, 'profile')}
                      onChange={(key, value) => setOwn({ ...own, [key]: value })}
                    />
                  </FieldGroup>
                  <LightsBlock
                    owner={{ kind: 'profile', id: profile.id }}
                    candidates={{ kind: 'model', id: model.id }}
                    above={[{ kind: 'model', id: model.id }]}
                    follows={followsOf(levels)}
                  />
                </>
              }
              footer={
                <>
                  {alert}
                  {buttons}
                </>
              }
            />
          </div>
        )}
      </Form>
      {unsaved.dialog}
    </>
  );
}

/** Waits for the profile's own settings, so the form starts from what is stored. */
function ExistingProfileForm({
  model,
  profile,
  title,
  onDone,
}: {
  model: PrinterModel;
  profile: PrinterProfile;
  title: string;
  onDone: () => void;
}) {
  const api = useApi();
  const levels = useQuery(profileSettingsQuery(api, profile.id));
  if (levels.data === undefined) {
    return (
      <p role={levels.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {levels.isError ? (
          <Trans>Could not load the profile’s own settings.</Trans>
        ) : (
          <Trans>Loading the profile…</Trans>
        )}
      </p>
    );
  }
  return (
    <ProfileForm
      model={model}
      profile={profile}
      levels={levels.data}
      title={title}
      onDone={onDone}
    />
  );
}

/** Adds a profile to a model, or changes one with its own settings. */
export function ProfileDialog({
  model,
  profile,
  isOpen,
  onClose,
}: {
  model: PrinterModel;
  profile: PrinterProfile | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const name = profile?.name ?? '';
  const modelName = model.name;
  const title = profile === null ? t`Add a profile to ${modelName}` : t`Change ${name}`;
  return (
    <Modal
      title={title}
      wide={profile !== null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {profile === null ? (
        <ProfileForm model={model} profile={null} levels={null} title={title} onDone={onClose} />
      ) : (
        <ExistingProfileForm model={model} profile={profile} title={title} onDone={onClose} />
      )}
    </Modal>
  );
}
