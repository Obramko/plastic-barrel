import { Archive, Grid, Merge, Play, Renew, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useNavigate } from '@tanstack/react-router';
import { type FormEvent, lazy, useId, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { pictureBody } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';
import { PictureUpload } from '../../ui/PictureUpload.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { platesToFill } from '../fill/plan.ts';
import { PrintForPart, platesForPart } from '../printing/PrintForPart.tsx';
import { BackLink, Chip, LoadState, PartThumb } from './bits.tsx';
import { shownVersion } from './currentVersion.ts';
import { PartColoursEditor } from './PartColoursEditor.tsx';
import {
  PARTS_KEY,
  type Part,
  partQuery,
  partsQuery,
  platesQuery,
  productsQuery,
} from './queries.ts';

const MergePartsDialog = lazy(() =>
  import('./MergePartsDialog.tsx').then((module) => ({ default: module.MergePartsDialog })),
);

/**
 * A part's page (spec 2.1): its colours, picture and name, where it is used, and archiving or
 * deleting it.
 */
export function PartDetail({ partId }: { partId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'catalog.manage');
  const starter = me != null && can(me, 'prints.start');
  const merger = me != null && can(me, 'catalog.merge');
  const [merging, setMerging] = useState(false);
  // The plate to print the part from: `null` lets the person choose, `undefined` is no dialog.
  const [printing, setPrinting] = useState<string | null | undefined>(undefined);
  const parts = useQuery(partsQuery(api));
  const part = parts.data?.find((candidate) => candidate.id === partId);

  function replace(next: Part) {
    queryClient.setQueryData<Part[]>(PARTS_KEY, (list) =>
      list?.map((candidate) => (candidate.id === next.id ? next : candidate)),
    );
  }

  if (part === undefined) {
    return (
      <>
        <BackLink to="/parts">
          <Trans>Parts</Trans>
        </BackLink>
        {parts.data === undefined ? (
          <LoadState failed={parts.isError}>
            <Trans>Loading the part…</Trans>
          </LoadState>
        ) : (
          <MergedPart partId={partId} />
        )}
      </>
    );
  }

  async function setArchived(archived: boolean): Promise<string | null> {
    const { data, error } = await api.PATCH('/api/parts/{id}', {
      params: { path: { id: partId } },
      body: { archived },
    });
    if (data === undefined) return errorMessage(error);
    replace(data);
    return null;
  }

  const mergedNames = part.mergedNames.join(', ');
  return (
    <>
      <BackLink to="/parts">
        <Trans>Parts</Trans>
      </BackLink>
      <PageHeader
        title={part.name}
        summary={
          <>
            {part.archived && <Chip>{t`Archived`}</Chip>}
            {part.mergedNames.length > 0 && <span>{t`Merged from: ${mergedNames}`}</span>}
          </>
        }
        actions={
          <div className="flex flex-wrap items-start gap-2">
            {starter && (
              <Button variant="brass" onPress={() => setPrinting(null)}>
                <Play size={16} aria-hidden="true" />
                <Trans>Print</Trans>
              </Button>
            )}
            <FillWithPart partId={part.id} />
            {merger && !part.archived && (
              <Button onPress={() => setMerging(true)}>
                <Merge size={16} aria-hidden="true" />
                <Trans>Merge</Trans>
              </Button>
            )}
            {manage && <ArchiveButton archived={part.archived} onPress={setArchived} />}
          </div>
        }
      />
      <div className="grid max-w-[80rem] gap-8 desk:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-8">
          <PartColoursEditor part={part} manage={manage} onChange={replace} />
          <PartUses part={part} onPrint={starter ? setPrinting : undefined} />
          {manage && <DeletePart part={part} onArchive={() => setArchived(true)} />}
        </div>
        <aside className="order-first flex flex-col gap-6 desk:order-none">
          <PartPicture part={part} manage={manage} onChange={replace} />
          {manage && <PartName part={part} onChange={replace} />}
        </aside>
      </div>
      {printing !== undefined && (
        <PrintForPart
          part={part}
          plateId={printing ?? undefined}
          onClose={() => setPrinting(undefined)}
        />
      )}
      <LazyDialog
        isOpen={merging}
        title={t`Merge with another part`}
        onClose={() => setMerging(false)}
      >
        {merging && <MergePartsDialog part={part} onClose={() => setMerging(false)} />}
      </LazyDialog>
    </>
  );
}

/** Leads on from the page of a part that was merged into another; says so when there is none. */
function MergedPart({ partId }: { partId: string }) {
  const part = useQuery(partQuery(useApi(), partId));
  if (part.isPending) {
    return (
      <LoadState failed={false}>
        <Trans>Loading the part…</Trans>
      </LoadState>
    );
  }
  if (part.data !== undefined && part.data.id !== partId) {
    return <Navigate to="/parts/$partId" params={{ partId: part.data.id }} replace />;
  }
  return (
    <p className="m-0 text-muted">
      <Trans>That part no longer exists.</Trans>
    </p>
  );
}

/**
 * "Fill the bed" with this part, from the plate that suits it best; the page lets another be
 * chosen. Off with the reason when no plate has a project to take the part from.
 */
function FillWithPart({ partId }: { partId: string }) {
  const api = useApi();
  const navigate = useNavigate();
  const reasonId = useId();
  const plates = useQuery(platesQuery(api));
  const found = plates.data === undefined ? null : platesToFill(plates.data, partId);
  const plateId = found?.plates[0]?.plate.id;
  const reason = plates.isError ? (
    <Trans>Could not read the plates.</Trans>
  ) : found?.refusal === 'no_plate' ? (
    <Trans>No plate gives this part.</Trans>
  ) : found?.refusal === 'no_project' ? (
    <Trans>No plate with this part has a slicer project.</Trans>
  ) : found?.refusal === 'unusable' ? (
    <Trans>The farm cannot use the slicer projects of this part’s plates.</Trans>
  ) : null;
  return (
    <div className="flex flex-col items-start gap-1.5 desk:items-end">
      <Button
        isDisabled={plateId === undefined}
        {...(reason === null ? {} : { 'aria-describedby': reasonId })}
        onPress={() => {
          if (plateId === undefined) return;
          void navigate({
            to: '/plates/$plateId/fill',
            params: { plateId },
            search: { part: partId },
          });
        }}
      >
        <Grid size={16} aria-hidden="true" />
        <Trans>Fill the bed</Trans>
      </Button>
      {reason !== null && (
        <span id={reasonId} className="max-w-60 text-meta text-muted desk:text-right">
          {reason}
        </span>
      )}
    </div>
  );
}

/** Archives or restores a catalog entry; shows a refusal under it. */
export function ArchiveButton({
  archived,
  onPress,
}: {
  archived: boolean;
  onPress: (archived: boolean) => Promise<string | null>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-2">
      <Button
        isPending={pending}
        onPress={async () => {
          setPending(true);
          setError(await onPress(!archived).catch(() => null));
          setPending(false);
        }}
      >
        {archived ? (
          <Renew size={16} aria-hidden="true" />
        ) : (
          <Archive size={16} aria-hidden="true" />
        )}
        {archived ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
      </Button>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

function PartPicture({
  part,
  manage,
  onChange,
}: {
  part: Part;
  manage: boolean;
  onChange: (part: Part) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="surface flex flex-col items-start gap-3 p-4">
      <PartThumb imageId={part.imageId} className="size-30" />
      <p className="m-0 text-meta text-muted">
        <Trans>Picture</Trans>
      </p>
      {manage && (
        <div className="flex flex-wrap items-start gap-2">
          <PictureUpload
            label={part.imageId === null ? t`Upload a picture` : t`Replace`}
            onFile={async (file) => {
              const { data, error } = await api.PUT('/api/parts/{id}/picture', {
                params: { path: { id: part.id } },
                ...pictureBody(file),
              });
              if (data === undefined) return errorMessage(error);
              onChange(data);
              return null;
            }}
          />
          {part.imageId !== null && (
            <Button
              variant="quiet"
              onPress={async () => {
                const { data, error } = await api.DELETE('/api/parts/{id}/picture', {
                  params: { path: { id: part.id } },
                });
                if (data === undefined) setError(errorMessage(error));
                else onChange(data);
              }}
            >
              <Trans>Remove</Trans>
            </Button>
          )}
        </div>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

function PartName({ part, onChange }: { part: Part; onChange: (part: Part) => void }) {
  const { t } = useLingui();
  const api = useApi();
  const [name, setName] = useState(part.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = name.trim() !== '' && name.trim() !== part.name;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty) return;
    setPending(true);
    const { data, error: refused } = await api.PATCH('/api/parts/{id}', {
      params: { path: { id: part.id } },
      body: { name: name.trim() },
    });
    setPending(false);
    if (data === undefined) setError(errorMessage(refused));
    else {
      setError(null);
      onChange(data);
    }
  }

  return (
    <form
      aria-label={t`Name`}
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-3"
    >
      <TextField label={t`Name`} value={name} onChange={setName} isRequired />
      {dirty && (
        <Button type="submit" variant="brass" className="self-start" isPending={pending}>
          <Trans>Save name</Trans>
        </Button>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </form>
  );
}

/**
 * The products and plates that use the part. With `onPrint`, a plate that can print the part is a
 * button that starts a print from it.
 */
function PartUses({
  part,
  onPrint,
}: {
  part: Part;
  onPrint?: ((plateId: string) => void) | undefined;
}) {
  const { t } = useLingui();
  const api = useApi();
  const products = useQuery(productsQuery(api));
  const plates = useQuery(platesQuery(api));
  const inProducts = (products.data ?? []).filter((product) =>
    product.lines.some((line) => line.partId === part.id),
  );
  const onPlates = (plates.data ?? []).flatMap((plate) => {
    const shown = shownVersion(plate);
    const count = (shown?.yields as Record<string, number> | undefined)?.[part.id];
    return count === undefined ? [] : [{ plate, count }];
  });
  const printable = new Set(platesForPart(plates.data ?? [], part.id).map(({ plate }) => plate.id));
  return (
    <Section title={t`Where it is used`}>
      {inProducts.length === 0 && onPlates.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No product or plate uses this part yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-wrap items-center gap-2 p-0">
          {inProducts.map((product) => {
            const name = product.name;
            return (
              <li key={product.id} className="min-w-0 max-w-full">
                <Link
                  to="/products/$productId"
                  params={{ productId: product.id }}
                  className="no-underline"
                >
                  <Chip wrap>{t`Product: ${name}`}</Chip>
                </Link>
              </li>
            );
          })}
          {onPlates.map(({ plate, count }) => {
            const name = plate.name;
            const label = t`Plate: ${name} ×${count}`;
            return (
              <li key={plate.id} className="min-w-0 max-w-full">
                {onPrint !== undefined && printable.has(plate.id) ? (
                  <AriaButton
                    aria-label={t`Print: ${label}`}
                    onPress={() => onPrint(plate.id)}
                    className="flex min-h-11 max-w-full cursor-pointer items-center rounded-full border-0 bg-transparent p-0 outline-brass-hi hover:[&>span]:border-control-edge hover:[&>span]:text-text data-[focus-visible]:outline-2"
                  >
                    <Chip wrap>
                      <Play size={14} aria-hidden="true" className="shrink-0" />
                      {label}
                    </Chip>
                  </AriaButton>
                ) : (
                  <Chip wrap>{label}</Chip>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/**
 * Deleting the part. What the screen knows uses it (products, plate versions) is said
 * up front and keeps the button off; anything else the server finds, such as an order, comes back
 * as a refusal that offers archiving instead.
 */
function DeletePart({ part, onArchive }: { part: Part; onArchive: () => Promise<string | null> }) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const products = useQuery(productsQuery(api));
  const plates = useQuery(platesQuery(api));
  const [asking, setAsking] = useState(false);
  const partName = part.name;
  const [inUse, setInUse] = useState(false);

  const productCount = (products.data ?? []).filter((product) =>
    product.lines.some((line) => line.partId === part.id),
  ).length;
  const versionCount = (plates.data ?? [])
    .flatMap((plate) => plate.versions)
    .filter((version) => (version.yields as Record<string, number>)[part.id] !== undefined).length;
  const uses = [
    productCount > 0 &&
      t({ message: plural(productCount, { one: '# product', other: '# products' }) }),
    versionCount > 0 &&
      t({ message: plural(versionCount, { one: '# plate version', other: '# plate versions' }) }),
  ].filter((use): use is string => use !== false);
  const usedBy = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(uses);

  return (
    <Section title={t`Delete`}>
      {uses.length > 0 && (
        <Alert tone="info">
          <Trans>
            Cannot be deleted: used by {usedBy}. Archive it instead: it stays in the history and
            cannot be put into new products or orders.
          </Trans>
        </Alert>
      )}
      <Button
        variant="danger"
        className="self-start"
        isDisabled={uses.length > 0}
        onPress={() => {
          setInUse(false);
          setAsking(true);
        }}
      >
        <TrashCan size={16} aria-hidden="true" />
        <Trans>Delete part</Trans>
      </Button>
      <ConfirmDialog
        title={inUse ? t`The part is in use` : t`Delete part`}
        isOpen={asking}
        onClose={() => setAsking(false)}
        confirmLabel={inUse ? t`Archive` : t`Delete part`}
        confirmIcon={inUse ? Archive : TrashCan}
        tone={inUse ? 'brass' : 'danger'}
        onConfirm={async () => {
          if (inUse) return onArchive();
          const { response, error } = await api.DELETE('/api/parts/{id}', {
            params: { path: { id: part.id } },
          });
          if (response.ok) {
            queryClient.setQueryData<Part[]>(PARTS_KEY, (list) =>
              list?.filter((candidate) => candidate.id !== part.id),
            );
            void navigate({ to: '/parts' });
            return null;
          }
          if ((error as { code?: string } | undefined)?.code === 'part_in_use') {
            // The dialog stays open and turns into the offer to archive.
            setInUse(true);
            return t`Something still uses this part.`;
          }
          return errorMessage(error);
        }}
      >
        {inUse ? (
          <Trans>
            Archive it instead: it stays in the history and cannot be put into new products or
            orders.
          </Trans>
        ) : (
          <Trans>The part {partName} is deleted for good.</Trans>
        )}
      </ConfirmDialog>
    </Section>
  );
}
