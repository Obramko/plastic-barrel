import { ArrowLeft, CheckmarkOutline, CloudDownload, Search } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { Input, SearchField, ToggleButton } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import {
  CATALOG_KEY,
  CatalogError,
  type CatalogModel,
  type CatalogRelease,
  type CatalogStop,
  catalogImageUrl,
  catalogModelsQuery,
  catalogVendorsQuery,
  type ImportPreview,
  type ImportResult,
} from '../../app/catalog.ts';
import { MODELS_KEY, PROFILES_KEY, useBedText } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { CatalogStopMessage } from './CatalogStopMessage.tsx';
import { ModelPicture } from './ModelPicture.tsx';

const SOURCE = 'orca';

/** A picked model and the nozzle variants picked with it. */
type Picks = Record<string, { name: string; variants: string[] }>;

/** The variant picked first: the 0.4 mm nozzle, or the first one when there is none (spec 4.12.1). */
export function firstVariant(variants: string[]): string[] {
  const standard = variants.find((variant) => Number(variant) === 0.4) ?? variants[0];
  return standard === undefined ? [] : [standard];
}

/** Orca names models with their vendor in front; the card under the vendor does not repeat it. */
function shortName(model: { vendor: string; name: string }): string {
  return model.name.startsWith(`${model.vendor} `)
    ? model.name.slice(model.vendor.length + 1)
    : model.name;
}

const matches = (text: string, query: string) =>
  text.toLocaleLowerCase().includes(query.toLocaleLowerCase());

function stopOf(error: unknown): CatalogStop | null {
  return error instanceof CatalogError ? error.stop : null;
}

/** "From OrcaSlicer v2.4.2 (AGPL-3.0)", linked to the files at that release. */
function Attribution({ release }: { release: CatalogRelease }) {
  const { t } = useLingui();
  const { name, label, license } = release;
  const text = license === null ? t`From ${name} ${label}` : t`From ${name} ${label} (${license})`;
  return release.url === null ? (
    <span>{text}</span>
  ) : (
    <a href={release.url} target="_blank" rel="noreferrer" className="text-muted">
      {text}
    </a>
  );
}

function ModelCard({
  model,
  picked,
  onPick,
}: {
  model: CatalogModel;
  picked: string[] | null;
  onPick: (variants: string[] | null) => void;
}) {
  const { t } = useLingui();
  const name = shortName(model);
  const imported = model.imported;
  const importedVariants = imported?.variants.join(', ') ?? '';
  return (
    <li
      className={`surface flex flex-col gap-2 p-3 ${picked === null ? '' : 'shadow-[inset_0_0_0_1px_var(--color-brass-hi)]'}`}
    >
      <ModelPicture
        src={model.hasImage ? catalogImageUrl(SOURCE, model.key) : null}
        className="aspect-square h-auto w-full"
      />
      <Checkbox
        isSelected={picked !== null}
        onChange={(selected) => onPick(selected ? firstVariant(model.variants) : null)}
      >
        <span className="font-medium">{name}</span>
      </Checkbox>
      {imported !== null && (
        <span className="inline-flex items-center gap-1 text-meta text-muted">
          <CheckmarkOutline size={12} aria-hidden="true" className="text-done" />
          {importedVariants === '' ? (
            <Trans>Imported</Trans>
          ) : (
            <Trans>Imported: {importedVariants}</Trans>
          )}
        </span>
      )}
      {picked !== null && model.variants.length > 0 && (
        <fieldset className="m-0 flex flex-wrap gap-1 border-0 p-0">
          <legend className="sr-only">{t`Nozzles of ${name}`}</legend>
          {model.variants.map((variant) => (
            <ToggleButton
              key={variant}
              isSelected={picked.includes(variant)}
              onChange={(on) =>
                onPick(
                  on
                    ? model.variants.filter((v) => v === variant || picked.includes(v))
                    : picked.filter((v) => v !== variant),
                )
              }
              aria-label={t`${variant} mm nozzle`}
              className="mono inline-flex min-h-9 cursor-pointer items-center rounded-control border border-control-edge px-2.5 text-meta text-muted outline-brass-hi data-[selected]:border-brass-hi data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2"
            >
              {variant}
            </ToggleButton>
          ))}
        </fieldset>
      )}
    </li>
  );
}

function VendorModels({
  vendor,
  query,
  showPellets,
  picks,
  onPick,
}: {
  vendor: string;
  query: string;
  showPellets: boolean;
  picks: Picks;
  onPick: (model: CatalogModel, variants: string[] | null) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const models = useQuery(catalogModelsQuery(api, SOURCE, vendor));
  const stop = stopOf(models.error);
  if (models.data === undefined) {
    if (stop !== null) return <CatalogStopMessage stop={stop} />;
    return (
      <p role={models.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {models.isError ? (
          <Trans>Could not load the models of {vendor}.</Trans>
        ) : (
          <Trans>Loading the models of {vendor}…</Trans>
        )}
      </p>
    );
  }
  const shown = models.data.models.filter(
    (model) =>
      (query === '' || matches(vendor, query) || matches(model.name, query)) &&
      (showPellets || model.technology !== 'fgf' || picks[model.key] !== undefined),
  );
  const hidden = models.data.models.filter((model) => model.technology === 'fgf').length;
  return (
    <div className="flex flex-col gap-3">
      {!showPellets && hidden > 0 && (
        <p className="m-0 text-meta text-muted">
          {t({
            message: plural(hidden, {
              one: '# pellet printer is hidden.',
              other: '# pellet printers are hidden.',
            }),
          })}
        </p>
      )}
      {shown.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No models of {vendor} match.</Trans>
        </p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 desk:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
          {shown.map((model) => (
            <ModelCard
              key={model.key}
              model={model}
              picked={picks[model.key]?.variants ?? null}
              onPick={(variants) => onPick(model, variants)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** "New", "Changes: bed, picture" or "Up to date" for one row of the preview. */
function useActionText(): (action: 'create' | 'update' | 'unchanged', changes: string[]) => string {
  const { t } = useLingui();
  const changeNames = useChangeNames();
  return (action, changes) => {
    if (action === 'create') return t`New`;
    if (action === 'unchanged') return t`Up to date`;
    const fields = changeNames(changes);
    return t`Changes: ${fields}`;
  };
}

/** The fields a re-import changes, in words. */
function useChangeNames(): (changes: string[]) => string {
  const { t } = useLingui();
  const names: Record<string, string> = {
    vendor: t`vendor`,
    name: t`name`,
    technology: t`material`,
    variants: t`nozzle variants`,
    bed: t`bed`,
    picture: t`picture`,
    model: t`model`,
    variant: t`nozzle variant`,
    nozzleDiameters: t`nozzle diameter`,
    nozzleType: t`nozzle type`,
    gcodeFlavor: t`G-code flavour`,
  };
  return (changes) => changes.map((change) => names[change] ?? change).join(', ');
}

function PreviewList({ preview }: { preview: ImportPreview }) {
  const bedText = useBedText();
  const action = useActionText();
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col p-0">
        {preview.models.map((model) => (
          <li key={model.key} className="flex flex-col gap-1 border-rule border-t py-2">
            <span className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-medium">{model.name}</span>
              <span className="text-meta text-muted">{action(model.action, model.changes)}</span>
            </span>
            <span className="text-meta text-muted">
              {bedText.size(model.bed)} · {bedText.height(model.bed)}
            </span>
            <ul className="m-0 list-none p-0 pl-3">
              {model.profiles.map((profile) => (
                <li key={profile.key} className="flex flex-wrap justify-between gap-x-3 text-meta">
                  <span>
                    {profile.name}
                    {profile.ownBed && (
                      <span className="text-muted">
                        {' '}
                        · {bedText.size(profile.bed)}, {bedText.height(profile.bed)}
                      </span>
                    )}
                  </span>
                  <span className="text-muted">{action(profile.action, profile.changes)}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {preview.failed.length > 0 && (
        <Alert tone="warning">
          <p className="m-0">
            <Trans>These cannot be imported:</Trans>
          </p>
          <ul className="m-0 pl-4">
            {preview.failed.map((failure) => (
              <li key={`${failure.key}|${failure.variant ?? ''}`}>
                {failure.key}
                {failure.variant === null ? '' : ` ${failure.variant}`}: {failure.reason}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </div>
  );
}

function ReviewDialog({
  picks,
  isOpen,
  onClose,
  onImported,
}: {
  picks: Picks;
  isOpen: boolean;
  onClose: () => void;
  onImported: (result: ImportOutcome) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const body = {
    models: Object.entries(picks).map(([key, pick]) => ({ key, variants: pick.variants })),
  };
  const preview = useQuery({
    queryKey: [...CATALOG_KEY, SOURCE, 'preview', body] as const,
    enabled: isOpen,
    gcTime: 0,
    queryFn: async () => {
      const { data, error, response } = await api.POST('/api/catalog/{source}/import/preview', {
        params: { path: { source: SOURCE } },
        body,
      });
      if (data === undefined) throw new CatalogError('POST preview', response.status, error);
      return data;
    },
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/catalog/{source}/import', {
        params: { path: { source: SOURCE } },
        body,
      });
      if (data === undefined) {
        const stop = new CatalogError('POST import', 0, failure).stop;
        if (stop !== null) onImported({ imported: [], failed: [], stopped: stop });
        else setError(errorMessage(failure) ?? t`The server did not import the models.`);
        return;
      }
      onImported(data);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const stop = stopOf(preview.error);
  const nothing = preview.data?.models.length === 0;
  return (
    <Modal
      title={t`Review the import`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {preview.data !== undefined ? (
        <PreviewList preview={preview.data} />
      ) : stop !== null ? (
        <CatalogStopMessage stop={stop} />
      ) : (
        <p role={preview.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {preview.isError ? (
            <Trans>Could not read what the import would do.</Trans>
          ) : (
            <Trans>Reading the models from the printer database…</Trans>
          )}
        </p>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={preview.data === undefined || nothing}
          onPress={() => void apply()}
        >
          {!pending && <CloudDownload size={16} aria-hidden="true" />}
          <Trans>Import</Trans>
        </Button>
      </div>
    </Modal>
  );
}

/** What an import stored, what failed and why it stopped. */
type ImportOutcome = Pick<ImportResult, 'imported' | 'failed' | 'stopped'>;

function ResultMessage({ result }: { result: ImportOutcome }) {
  const { t } = useLingui();
  const models = result.imported.length;
  const profiles = result.imported.reduce((sum, model) => sum + model.profiles.length, 0);
  const modelsText = t({ message: plural(models, { one: '# model', other: '# models' }) });
  const profilesText = t({ message: plural(profiles, { one: '# profile', other: '# profiles' }) });
  return (
    <div className="flex flex-col gap-2">
      {models > 0 && (
        <Alert tone="info">
          <Trans>
            Imported {modelsText} with {profilesText}.
          </Trans>{' '}
          <Link to="/printer-models">
            <Trans>See the printer models</Trans>
          </Link>
        </Alert>
      )}
      {result.failed.length > 0 && (
        <Alert tone="warning">
          <p className="m-0">
            <Trans>These were not imported:</Trans>
          </p>
          <ul className="m-0 pl-4">
            {result.failed.map((failure) => (
              <li key={`${failure.key}|${failure.variant ?? ''}`}>
                {failure.key}
                {failure.variant === null ? '' : ` ${failure.variant}`}: {failure.reason}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {result.stopped !== null && <CatalogStopMessage stop={result.stopped} />}
    </div>
  );
}

/**
 * The picker for Orca Slicer's printer database (spec 4.12.1), modelled on Orca's setup wizard:
 * vendors on the side, a search, a card per model with its picture; under a picked model its nozzle
 * variants, with only 0.4 picked at first. Pellet printers stay hidden until asked for.
 */
export function OrcaPicker() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const allowed = me != null && can(me, 'printers.manage');
  const vendors = useQuery({ ...catalogVendorsQuery(api, SOURCE), enabled: allowed });
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [showPellets, setShowPellets] = useState(false);
  const [picks, setPicks] = useState<Picks>({});
  const [reviewing, setReviewing] = useState(false);
  const [result, setResult] = useState<ImportOutcome | null>(null);

  const listed = useMemo(
    () =>
      (vendors.data?.vendors ?? []).filter(
        (vendor) =>
          query === '' ||
          matches(vendor.name, query) ||
          vendor.models.some((model) => matches(model, query)),
      ),
    [vendors.data, query],
  );
  const vendor =
    chosen !== null && listed.some((candidate) => candidate.id === chosen)
      ? chosen
      : (listed[0]?.id ?? null);
  const pickedModels = Object.keys(picks).length;
  const pickedProfiles = Object.values(picks).reduce((sum, pick) => sum + pick.variants.length, 0);

  function pick(model: CatalogModel, variants: string[] | null) {
    setPicks((previous) => {
      const next = { ...previous };
      if (variants === null) delete next[model.key];
      else next[model.key] = { name: model.name, variants };
      return next;
    });
  }

  function imported(outcome: ImportOutcome) {
    setResult(outcome);
    setReviewing(false);
    if (outcome.imported.length > 0) {
      setPicks({});
      void queryClient.invalidateQueries({ queryKey: MODELS_KEY });
      void queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
      void queryClient.invalidateQueries({ queryKey: [...CATALOG_KEY, SOURCE, 'models'] });
    }
  }

  const back = (
    <Link
      to="/printer-models"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-muted no-underline hover:text-text"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Back to the printer models</Trans>
    </Link>
  );
  if (!allowed) {
    return (
      <>
        {back}
        <PageHeader title={t`Update the printer database`} />
        <p className="m-0 text-muted">
          <Trans>Importing printer models needs the printers.manage permission.</Trans>
        </p>
      </>
    );
  }
  const stop = stopOf(vendors.error);
  return (
    <>
      {back}
      <PageHeader
        title={t`Update the printer database`}
        summary={vendors.data !== undefined && <Attribution release={vendors.data.release} />}
      />
      {result !== null && <ResultMessage result={result} />}
      {vendors.data === undefined ? (
        stop !== null ? (
          <CatalogStopMessage stop={stop} />
        ) : (
          <p role={vendors.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {vendors.isError ? (
              <Trans>Could not load Orca Slicer’s printer database.</Trans>
            ) : (
              <Trans>Loading Orca Slicer’s printer database…</Trans>
            )}
          </p>
        )
      ) : (
        <div className="grid gap-6 pb-24 desk:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="flex flex-col gap-3">
            <SearchField
              aria-label={t`Search vendors and models`}
              value={query}
              onChange={setQuery}
              className="relative"
            >
              <Search
                size={16}
                aria-hidden="true"
                className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 text-muted"
              />
              <Input
                placeholder={t`Search`}
                className="field min-h-11 w-full pr-3 pl-9 text-text outline-brass-hi placeholder:text-faint data-[focus-visible]:outline-2"
              />
            </SearchField>
            <nav aria-label={t`Vendors`}>
              <ul className="m-0 flex max-h-[24rem] list-none flex-col gap-0.5 overflow-y-auto p-0 desk:max-h-[70dvh]">
                {listed.map((candidate) => {
                  const count = candidate.models.length;
                  return (
                    <li key={candidate.id}>
                      <button
                        type="button"
                        aria-current={candidate.id === vendor ? 'true' : undefined}
                        onClick={() => setChosen(candidate.id)}
                        className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-0 bg-transparent px-2.5 text-left text-muted hover:text-text aria-[current=true]:bg-brass-tint aria-[current=true]:text-brass-hi"
                      >
                        <span className="truncate">{candidate.name}</span>
                        <span className="mono text-meta">{count}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 font-semibold text-heading">{vendor ?? ''}</h2>
              <Checkbox isSelected={showPellets} onChange={setShowPellets}>
                <Trans>Show pellet printers</Trans>
              </Checkbox>
            </div>
            {vendor === null ? (
              <p className="m-0 text-muted">
                <Trans>No vendor or model matches the search.</Trans>
              </p>
            ) : (
              <VendorModels
                vendor={vendor}
                query={query}
                showPellets={showPellets}
                picks={picks}
                onPick={pick}
              />
            )}
          </div>
        </div>
      )}
      {pickedModels > 0 && (
        <div className="surface fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-between gap-3 p-3 shadow-surface desk:inset-x-auto desk:right-6 desk:bottom-6 desk:left-[calc(14rem+1.5rem)]">
          <span>
            {t({
              message: plural(pickedModels, {
                one: '# model picked',
                other: '# models picked',
              }),
            })}
            {' · '}
            {t({
              message: plural(pickedProfiles, { one: '# profile', other: '# profiles' }),
            })}
          </span>
          <Button variant="brass" onPress={() => setReviewing(true)}>
            <Trans>Review the import</Trans>
          </Button>
        </div>
      )}
      {reviewing && (
        <ReviewDialog
          picks={picks}
          isOpen
          onClose={() => setReviewing(false)}
          onImported={imported}
        />
      )}
    </>
  );
}
