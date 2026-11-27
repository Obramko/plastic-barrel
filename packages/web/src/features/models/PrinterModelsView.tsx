import { Add, CloudDownload, Edit, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, type PrinterModel, type PrinterProfile, useApi } from '../../app/api.ts';
import {
  imageUrl,
  MODELS_KEY,
  modelsQuery,
  PROFILES_KEY,
  pictureBody,
  profilesQuery,
  useAttribution,
  useBedText,
} from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { can, canSeePrinterModels, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { PictureUpload } from '../../ui/PictureUpload.tsx';
import { Select } from '../../ui/Select.tsx';
import { SlicerEndpoint } from '../files/SlicerEndpoint.tsx';
import { ModelDialog } from './ModelDialog.tsx';
import { ModelPicture } from './ModelPicture.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import { byNozzleAndMode, useModeLines, useModeNames } from './profileModes.ts';

/** "Used by 2 printers", or nothing when no printer uses it. */
function useUsedBy(): (count: number) => string | null {
  const { t } = useLingui();
  return (count) =>
    count === 0
      ? null
      : t({ message: plural(count, { one: 'Used by # printer', other: 'Used by # printers' }) });
}

interface ProfileRowProps {
  model: PrinterModel;
  profile: PrinterProfile;
  /** The model's other profiles, where printers of this one can move when it is deleted. */
  others: PrinterProfile[];
  onAddProfile: () => void;
  /** False for someone who only sets up their slicer addresses here. */
  manage: boolean;
}

function ProfileRow({ model, profile, others, onAddProfile, manage }: ProfileRowProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const bedText = useBedText();
  const usedBy = useUsedBy();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = profile.name;
  const modeNames = useModeNames();
  const nozzles = profile.nozzleDiameters.map((size) => `${size}`).join(' + ');
  const used = usedBy(profile.printerCount);
  const count = profile.printerCount;
  const inUse = count > 0;
  const [replacement, setReplacement] = useState<string | null>(null);
  const replacementId = replacement ?? others[0]?.id ?? null;

  async function remove(): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/printer-profiles/{id}', {
      params: {
        path: { id: profile.id },
        query: inUse && replacementId !== null ? { replacementProfileId: replacementId } : {},
      },
    });
    if (!response.ok) return errorMessage(error) ?? t`The server did not delete the profile.`;
    await queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
    if (inUse) await queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
    return null;
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-rule border-t py-2">
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{name}</span>
        <span className="text-meta text-muted">
          {[
            nozzles === '' ? null : t`Nozzle ${nozzles} mm`,
            profile.mode === 'single' ? null : modeNames[profile.mode],
            profile.gcodeFlavor,
            profile.bed === null
              ? null
              : t`Own bed: ${bedText.size(profile.bed)}, ${bedText.height(profile.bed)}`,
            used,
          ]
            .filter((part) => part !== null)
            .join(' · ')}
        </span>
      </span>
      {profile.slicerEndpoint !== undefined && (
        <span className="w-full desk:ml-auto desk:w-auto">
          <SlicerEndpoint profile={{ ...profile, slicerEndpoint: profile.slicerEndpoint }} />
        </span>
      )}
      {manage && (
        <span className="flex gap-1">
          <Button
            variant="quiet"
            size="icon"
            aria-label={t`Change ${name}`}
            onPress={() => setEditing(true)}
          >
            <Edit size={16} aria-hidden="true" />
          </Button>
          <Button
            variant="quietDanger"
            size="icon"
            aria-label={t`Delete ${name}`}
            onPress={() => setDeleting(true)}
          >
            <TrashCan size={16} aria-hidden="true" />
          </Button>
        </span>
      )}
      {editing && (
        <ProfileDialog model={model} profile={profile} isOpen onClose={() => setEditing(false)} />
      )}
      {inUse && others.length === 0 ? (
        <Modal
          title={t`Cannot delete ${name} yet`}
          isOpen={deleting}
          onOpenChange={(open) => !open && setDeleting(false)}
        >
          <p className="m-0 text-muted">
            {t({
              message: plural(count, {
                one: '# printer uses this profile, and the model has no other profile for it. Add another profile to the model first.',
                other:
                  '# printers use this profile, and the model has no other profile for them. Add another profile to the model first.',
              }),
            })}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onPress={() => setDeleting(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="brass"
              onPress={() => {
                setDeleting(false);
                onAddProfile();
              }}
            >
              <Add size={16} aria-hidden="true" />
              <Trans>Add profile</Trans>
            </Button>
          </div>
        </Modal>
      ) : (
        <ConfirmDialog
          title={t`Delete ${name}?`}
          isOpen={deleting}
          onClose={() => setDeleting(false)}
          confirmLabel={t`Delete profile`}
          confirmIcon={TrashCan}
          onConfirm={remove}
        >
          {inUse && replacementId !== null ? (
            <div className="flex flex-col gap-4">
              <p className="m-0">
                {t({
                  message: plural(count, {
                    one: '# printer uses this profile. Choose the profile it moves to.',
                    other: '# printers use this profile. Choose the profile they move to.',
                  }),
                })}
              </p>
              <Select
                label={count === 1 ? t`Move it to` : t`Move them to`}
                options={others.map((other) => ({ id: other.id, label: other.name }))}
                value={replacementId}
                onChange={setReplacement}
              />
              <p className="m-0">
                <Trans>The profile is removed from its model. This cannot be undone.</Trans>
              </p>
            </div>
          ) : (
            <Trans>The profile is removed from its model. This cannot be undone.</Trans>
          )}
        </ConfirmDialog>
      )}
    </li>
  );
}

function ModelCard({
  model,
  profiles,
  manage,
}: {
  model: PrinterModel;
  profiles: PrinterProfile[];
  /** False for someone who only sets up their slicer addresses here: no changes to models. */
  manage: boolean;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const bedText = useBedText();
  const attribution = useAttribution()(model);
  const usedBy = useUsedBy();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = model.name;
  const used = usedBy(model.printerCount);
  const sorted = byNozzleAndMode(profiles);
  const modeLines = useModeLines(profiles);

  async function remove(): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/printer-models/{id}', {
      params: { path: { id: model.id } },
    });
    if (!response.ok) return errorMessage(error) ?? t`The server did not delete the model.`;
    await queryClient.invalidateQueries({ queryKey: MODELS_KEY });
    await queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
    return null;
  }

  async function upload(file: File): Promise<string | null> {
    const { data, error } = await api.PUT('/api/printer-models/{id}/image', {
      params: { path: { id: model.id } },
      ...pictureBody(file),
    });
    if (data === undefined) return errorMessage(error);
    await queryClient.invalidateQueries({ queryKey: MODELS_KEY });
    return null;
  }

  return (
    <li className="flex flex-col gap-3 border-rule border-t pt-4">
      <div className="flex items-start gap-4">
        <ModelPicture
          src={model.imageId === null ? null : imageUrl(model.imageId)}
          className="size-20"
        />
        <div className="flex min-w-0 grow flex-col gap-0.5">
          <h2 className="m-0 font-semibold text-label">{name}</h2>
          <span className="text-muted">
            {[
              model.vendor,
              bedText.size(model.bed),
              bedText.height(model.bed),
              model.technology === 'fgf' ? t`pellets` : null,
            ]
              .filter((part) => part !== null)
              .join(' · ')}
          </span>
          {used !== null && <span className="text-meta text-muted">{used}</span>}
          {attribution !== null && (
            <span className="text-meta text-muted">
              {attribution.url === null ? (
                attribution.text
              ) : (
                <a href={attribution.url} target="_blank" rel="noreferrer" className="text-muted">
                  {attribution.text}
                </a>
              )}
            </span>
          )}
        </div>
        {manage && (
          <span className="flex shrink-0 gap-1">
            <Button
              variant="quiet"
              size="icon"
              aria-label={t`Change ${name}`}
              onPress={() => setEditing(true)}
            >
              <Edit size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="quietDanger"
              size="icon"
              aria-label={t`Delete ${name}`}
              onPress={() => setDeleting(true)}
            >
              <TrashCan size={16} aria-hidden="true" />
            </Button>
          </span>
        )}
      </div>
      {modeLines.length > 0 && (
        <ul className="m-0 list-none p-0 text-meta text-muted desk:pl-24">
          {modeLines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {profiles.length > 0 && (
        <ul className="m-0 list-none p-0 desk:pl-24">
          {sorted.map((profile) => (
            <ProfileRow
              key={profile.id}
              model={model}
              profile={profile}
              others={profiles.filter(
                // Printers move only to a single-mode profile (IDEX spec 3.3).
                (other) => other.id !== profile.id && other.mode === 'single',
              )}
              onAddProfile={() => setAdding(true)}
              manage={manage}
            />
          ))}
        </ul>
      )}
      {manage && (
        <div className="flex flex-wrap gap-2 desk:pl-24">
          <Button onPress={() => setAdding(true)}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add profile</Trans>
          </Button>
          {model.source === null && (
            <PictureUpload
              label={model.imageId === null ? t`Upload a picture` : t`Replace the picture`}
              onFile={upload}
            />
          )}
        </div>
      )}
      {editing && <ModelDialog model={model} isOpen onClose={() => setEditing(false)} />}
      {adding && (
        <ProfileDialog model={model} profile={null} isOpen onClose={() => setAdding(false)} />
      )}
      <ConfirmDialog
        title={t`Delete ${name}?`}
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        confirmLabel={t`Delete model`}
        confirmIcon={TrashCan}
        onConfirm={remove}
      >
        <Trans>The model and its profiles are removed. This cannot be undone.</Trans>
      </ConfirmDialog>
    </li>
  );
}

/**
 * Printer models and their profiles (spec 3.2a, 3.2b), for `printers.manage`: entered by hand or
 * imported from Orca Slicer's printer database. People who may upload files see it read-only and set
 * up their own slicer addresses on the profile rows (personal slicer addresses).
 */
export function PrinterModelsView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && canSeePrinterModels(me);
  const manage = me != null && can(me, 'printers.manage');
  const models = useQuery({ ...modelsQuery(api), enabled: allowed });
  const profiles = useQuery({ ...profilesQuery(api), enabled: allowed });
  const [adding, setAdding] = useState(false);
  const count = models.data?.length ?? 0;

  return (
    <>
      <PageHeader
        title={t`Printer models`}
        summary={
          models.data === undefined ? undefined : (
            <span>{t({ message: plural(count, { one: '# model', other: '# models' }) })}</span>
          )
        }
        actions={
          manage && (
            <div className="flex flex-wrap gap-2">
              <Link
                to="/printer-models/import"
                className="inline-flex min-h-11 items-center gap-2 rounded-control bg-linear-to-b from-brass-hi to-brass-lo px-4 font-medium text-on-brass no-underline shadow-brass hover:from-brass-hover-hi hover:to-brass-hover-lo"
              >
                <CloudDownload size={16} aria-hidden="true" />
                <Trans>Update the printer database from Orca Slicer</Trans>
              </Link>
              <Button onPress={() => setAdding(true)}>
                <Add size={16} aria-hidden="true" />
                <Trans>Add model</Trans>
              </Button>
            </div>
          )
        }
      />
      {!allowed ? (
        <p className="m-0 text-muted">
          <Trans>Printer models need the printers.manage or files.upload permission.</Trans>
        </p>
      ) : models.data === undefined || profiles.data === undefined ? (
        <p
          role={models.isError || profiles.isError ? 'alert' : 'status'}
          className="m-0 text-muted"
        >
          {models.isError || profiles.isError ? (
            <Trans>Could not load the printer models.</Trans>
          ) : (
            <Trans>Loading the printer models…</Trans>
          )}
        </p>
      ) : models.data.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            No printer models yet. Import them from Orca Slicer’s printer database, or add one by
            hand.
          </Trans>
        </p>
      ) : (
        <ul className="m-0 flex max-w-[56rem] list-none flex-col gap-4 p-0">
          {models.data.map((model) => (
            <ModelCard
              key={model.id}
              model={model}
              profiles={(profiles.data ?? []).filter((profile) => profile.modelId === model.id)}
              manage={manage}
            />
          ))}
        </ul>
      )}
      {adding && <ModelDialog model={null} isOpen onClose={() => setAdding(false)} />}
    </>
  );
}
