import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type PrinterModel, useApi } from '../../app/api.ts';
import { MODELS_KEY } from '../../app/models.ts';
import {
  inheritedValues,
  type ModelSettingLevels,
  modelSettingsKey,
  modelSettingsQuery,
  ownChanges,
  ownValues,
  takesUtf8,
} from '../../app/ownSettings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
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
import { type BedDraft, bedOf, draftOf, NEW_BED, splitList } from './bedDraft.ts';
import { EditTabs, type EditTabsHandle } from './EditTabs.tsx';
import { LightsBlock } from './LightsBlock.tsx';

const MM = { minValue: 1, maxValue: 5000 };

/**
 * Width and depth, or a diameter, and the height of a bed, in millimetres. The height is for reference:
 * no start check reads it, as the farm does not know how tall a plate is.
 */
export function BedFields({
  draft,
  onChange,
}: {
  draft: BedDraft;
  onChange: (draft: BedDraft) => void;
}) {
  const { t } = useLingui();
  const set = (changes: Partial<BedDraft>) => onChange({ ...draft, ...changes });
  return (
    <>
      <SegmentedControl
        label={t`Bed`}
        value={draft.shape}
        onChange={(shape) => set({ shape })}
        options={[
          { id: 'rectangle', label: t`Rectangular` },
          { id: 'circle', label: t`Round` },
        ]}
      />
      <div className="flex flex-wrap gap-4">
        {draft.shape === 'rectangle' ? (
          <>
            <NumberField
              label={t`Width, mm`}
              value={draft.width}
              onChange={(width) => set({ width })}
              {...MM}
              incrementLabel={t`A millimetre wider`}
              decrementLabel={t`A millimetre narrower`}
            />
            <NumberField
              label={t`Depth, mm`}
              value={draft.depth}
              onChange={(depth) => set({ depth })}
              {...MM}
              incrementLabel={t`A millimetre deeper`}
              decrementLabel={t`A millimetre shallower`}
            />
          </>
        ) : (
          <NumberField
            label={t`Diameter, mm`}
            value={draft.diameter}
            onChange={(diameter) => set({ diameter })}
            {...MM}
            incrementLabel={t`A millimetre wider`}
            decrementLabel={t`A millimetre narrower`}
          />
        )}
        <NumberField
          label={t`Height, mm`}
          value={draft.height}
          onChange={(height) => set({ height })}
          {...MM}
          incrementLabel={t`A millimetre higher`}
          decrementLabel={t`A millimetre lower`}
          description={t`For reference: the farm does not check how tall a plate is yet.`}
        />
      </div>
    </>
  );
}

function ModelForm({
  model,
  levels,
  title,
  onDone,
}: {
  model: PrinterModel | null;
  /** The model's settings at each level; null for a new model, which has no printers yet. */
  levels: ModelSettingLevels | null;
  /** The dialog's title, which names the tabs of an existing model. */
  title: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const language = useFarmLanguage();
  const [vendor, setVendor] = useState(model?.vendor ?? '');
  const [name, setName] = useState(model?.name ?? '');
  const [technology, setTechnology] = useState<'fff' | 'fgf'>(model?.technology ?? 'fff');
  const [variants, setVariants] = useState((model?.variants ?? ['0.4']).join(', '));
  const [bed, setBed] = useState<BedDraft>(model === null ? NEW_BED : draftOf(model.bed));
  const [bedTouched, setBedTouched] = useState(model === null);
  const storedOwn = levels === null ? null : ownValues(levels, 'model');
  const [own, setOwn] = useState(storedOwn);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded] = useState(() => ({ vendor, name, technology, variants, bed, own }));
  const formRef = useRef<HTMLFormElement>(null);
  const tabs = useRef<EditTabsHandle>(null);
  const unsaved = useUnsavedChanges({
    isDirty: differs({ vendor, name, technology, variants, bed, own }, loaded),
    onSave: save,
    formRef,
  });

  /** Adds or changes the model; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    // The sizes field says what is wrong with its value; nothing goes to the server until it is fixed.
    if (own !== null && serviceSizesRefused(own)) {
      tabs.current?.show('service');
      return false;
    }
    setPending(true);
    setError(null);
    const body = {
      vendor: vendor.trim(),
      name: name.trim(),
      technology,
      variants: splitList(variants),
      // An outline from a source stays as it is unless the size was changed here.
      ...(bedTouched ? { bed: bedOf(bed) } : {}),
    };
    try {
      const { data, error: failure } =
        model === null
          ? await api.POST('/api/printer-models', { body: { ...body, bed: bedOf(bed) } })
          : await api.PATCH('/api/printer-models/{id}', {
              params: { path: { id: model.id } },
              body,
            });
      if (data === undefined) {
        setError(
          errorMessage(failure) ?? t`The server did not accept the model. Check the fields.`,
        );
        return false;
      }
      const changes = own === null || storedOwn === null ? {} : ownChanges(own, storedOwn);
      if (model !== null && Object.keys(changes).length > 0) {
        const { data: saved, error: refused } = await api.PUT('/api/printer-models/{id}/settings', {
          params: { path: { id: model.id } },
          body: changes,
        });
        if (saved === undefined) {
          setError(
            errorMessage(refused) ??
              t`The server did not accept the own settings. Check the fields.`,
          );
          return false;
        }
        queryClient.setQueryData(modelSettingsKey(model.id), saved);
      }
      await queryClient.invalidateQueries({ queryKey: MODELS_KEY });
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
        label={t`Vendor`}
        isRequired
        maxLength={100}
        value={vendor}
        onChange={setVendor}
        validate={(value) => (value.trim() === '' ? t`Say who makes the printer.` : null)}
      />
      <TextField
        label={t`Model`}
        isRequired
        maxLength={100}
        value={name}
        onChange={setName}
        validate={(value) => (value.trim() === '' ? t`Give the model a name.` : null)}
      />
      <SegmentedControl
        label={t`Prints from`}
        value={technology}
        onChange={setTechnology}
        options={[
          { id: 'fff', label: t`Filament` },
          { id: 'fgf', label: t`Pellets` },
        ]}
      />
      <TextField
        label={t`Nozzle variants`}
        description={t`Separate them with commas, such as 0.4, 0.6.`}
        value={variants}
        onChange={setVariants}
      />
    </>
  );
  const shapedNote = model !== null && model.bed.shape === 'polygon' && !bedTouched && (
    <p className="m-0 text-meta text-muted desk:col-span-2">
      <Trans>
        The bed has a shaped outline from its source. Changing its size here makes it a plain
        rectangle or circle.
      </Trans>
    </p>
  );
  const bedFields = (
    <BedFields
      draft={bed}
      onChange={(next) => {
        setBed(next);
        setBedTouched(true);
      }}
    />
  );
  const buttons = (
    <div data-wide className="flex flex-wrap justify-end gap-2">
      <Button onPress={() => unsaved.confirmLeave(onDone)}>
        <Trans>Cancel</Trans>
      </Button>
      <Button type="submit" variant="brass" isPending={pending}>
        {model === null ? <Trans>Add model</Trans> : <Trans>Save</Trans>}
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
        {model === null || own === null || levels === null ? (
          <>
            {identity}
            {shapedNote}
            {bedFields}
            {alert}
            {buttons}
          </>
        ) : (
          <div data-wide>
            <EditTabs
              ref={tabs}
              label={title}
              mainLabel={t`Model`}
              main={
                <div className="grid items-start gap-x-8 gap-y-4 desk:grid-cols-2">
                  {identity}
                  {shapedNote}
                  <div className="flex flex-col gap-4 desk:col-span-2">{bedFields}</div>
                  <div className="desk:col-span-2">
                    <FieldGroup
                      legend={t`Own settings`}
                      description={t`For every printer of this model; a printer can still set its own.`}
                    >
                      <OwnSettingsFields
                        level="model"
                        values={own}
                        inherited={inheritedValues(levels, 'model')}
                        onChange={setOwn}
                      />
                    </FieldGroup>
                  </div>
                </div>
              }
              maintenance={
                <div className="flex flex-col gap-6">
                  <BedLevelSettings
                    level="model"
                    values={own}
                    inherited={inheritedValues(levels, 'model')}
                    onChange={(key, value) => setOwn({ ...own, [key]: value })}
                  />
                  <OwnerMaintenance
                    owner={{ kind: 'model', id: model?.id ?? '' }}
                    name={name}
                    values={own}
                    inherited={inheritedValues(levels, 'model')}
                    onChange={(key, value) => setOwn({ ...own, [key]: value })}
                  />
                </div>
              }
              quirks={
                <QuirksSettings
                  level="model"
                  values={own}
                  inherited={inheritedValues(levels, 'model')}
                  onChange={(key, value) => setOwn({ ...own, [key]: value })}
                />
              }
              service={
                <ServiceFilesSettings
                  level="model"
                  values={own}
                  inherited={inheritedValues(levels, 'model')}
                  language={language}
                  utf8={takesUtf8(own, inheritedValues(levels, 'model'))}
                  withoutTitle
                  onChange={(changes) => setOwn({ ...own, ...changes })}
                />
              }
              lights={
                <>
                  <FieldGroup
                    legend={t`Light settings`}
                    description={t`For the lights of every printer of this model; a profile or a printer can still set its own.`}
                  >
                    <LightSettingsFields
                      level="model"
                      values={own}
                      inherited={inheritedValues(levels, 'model')}
                      onChange={(key, value) => setOwn({ ...own, [key]: value })}
                    />
                  </FieldGroup>
                  <LightsBlock
                    owner={{ kind: 'model', id: model.id }}
                    candidates={{ kind: 'model', id: model.id }}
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

/** Waits for the model's own settings, so the form starts from what is stored. */
function ExistingModelForm({
  model,
  title,
  onDone,
}: {
  model: PrinterModel;
  title: string;
  onDone: () => void;
}) {
  const api = useApi();
  const levels = useQuery(modelSettingsQuery(api, model.id));
  if (levels.data === undefined) {
    return (
      <p role={levels.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {levels.isError ? (
          <Trans>Could not load the model’s own settings.</Trans>
        ) : (
          <Trans>Loading the model…</Trans>
        )}
      </p>
    );
  }
  return <ModelForm model={model} levels={levels.data} title={title} onDone={onDone} />;
}

/** Adds a printer model by hand, or changes one with its own settings. */
export function ModelDialog({
  model,
  isOpen,
  onClose,
}: {
  model: PrinterModel | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const name = model?.name ?? '';
  const title = model === null ? t`Add a printer model` : t`Change ${name}`;
  return (
    <Modal
      title={title}
      wide={model !== null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {model === null ? (
        <ModelForm model={null} levels={null} title={title} onDone={onClose} />
      ) : (
        <ExistingModelForm model={model} title={title} onDone={onClose} />
      )}
    </Modal>
  );
}
