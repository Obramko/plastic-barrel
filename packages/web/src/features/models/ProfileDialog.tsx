import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type PrinterModel, type PrinterProfile, useApi } from '../../app/api.ts';
import { PROFILES_KEY } from '../../app/models.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { type BedDraft, bedOf, draftOf } from './bedDraft.ts';
import { BedFields } from './ModelDialog.tsx';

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

function ProfileForm({
  model,
  profile,
  onDone,
}: {
  model: PrinterModel;
  profile: PrinterProfile | null;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const firstVariant = model.variants[0] ?? '';
  const [name, setName] = useState(
    profile?.name ?? (firstVariant === '' ? model.name : `${model.name} ${firstVariant}`),
  );
  const [variant, setVariant] = useState(profile?.variant ?? firstVariant);
  const [nozzles, setNozzles] = useState(
    (profile?.nozzleDiameters ?? (Number(firstVariant) > 0 ? [Number(firstVariant)] : [])).join(
      ', ',
    ),
  );
  const [nozzleType, setNozzleType] = useState(profile?.nozzleType ?? '');
  const [flavor, setFlavor] = useState(profile?.gcodeFlavor ?? '');
  const [ownBed, setOwnBed] = useState(profile?.bed != null);
  const [bed, setBed] = useState<BedDraft>(draftOf(profile?.bed ?? model.bed));
  const [bedTouched, setBedTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const sizes = diameters(nozzles);
    if (sizes === null) {
      setError(t`Write each nozzle diameter in millimetres, such as 0.4.`);
      return;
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
        return;
      }
      await queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label={t`Name`}
        isRequired
        maxLength={100}
        value={name}
        onChange={setName}
        validate={(value) => (value.trim() === '' ? t`Give the profile a name.` : null)}
      />
      <TextField
        label={t`Nozzle variant`}
        description={t`As the slicer names it, such as 0.4 or 0.8HF.`}
        maxLength={20}
        value={variant}
        onChange={setVariant}
      />
      <TextField
        label={t`Nozzle diameter, mm`}
        description={t`One per extruder, separated with commas.`}
        value={nozzles}
        onChange={setNozzles}
      />
      <TextField
        label={t`Nozzle type`}
        description={t`Such as brass or hardened_steel. Leave empty when it does not matter.`}
        maxLength={64}
        value={nozzleType}
        onChange={setNozzleType}
      />
      <TextField
        label={t`G-code flavour`}
        description={t`Such as klipper or marlin.`}
        maxLength={64}
        value={flavor}
        onChange={setFlavor}
      />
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
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {profile === null ? <Trans>Add profile</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

/** Adds a profile to a model, or changes one. */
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
  return (
    <Modal
      title={profile === null ? t`Add a profile to ${modelName}` : t`Change ${name}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ProfileForm model={model} profile={profile} onDone={onClose} />
    </Modal>
  );
}
