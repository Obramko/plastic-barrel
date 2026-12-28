import { Trans, useLingui } from '@lingui/react/macro';
import type { ProjectProblem, SearchView, SourcePart, Wanted } from '@plastic-barrel/fill';
import type { BedView, PrinterProfile } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useBedText } from '../../app/models.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Select } from '../../ui/Select.tsx';
import { Beds, SearchState } from './BedResults.tsx';
import type { Group, SettingsVersion } from './plan.ts';

/** What became of the project a printer takes its settings from. */
export type SettingsState = 'loading' | 'ready' | 'gone' | 'failed' | ProjectProblem;

/** One printer: whether it takes part, where its settings come from and the beds it gets. */
export function PrinterRow({
  profile,
  bed,
  isSelected,
  onSelect,
  versions,
  versionId,
  onVersion,
  settings,
  results,
  parts,
  wanted,
  widest,
  onEnough,
  onMore,
}: {
  profile: PrinterProfile;
  /** The profile's own bed or its model's; undefined while the models load. */
  bed: BedView | undefined;
  isSelected: boolean;
  onSelect: (selected: boolean) => void;
  versions: readonly SettingsVersion[];
  versionId: string;
  onVersion: (versionId: string) => void;
  settings: SettingsState;
  results: ReadonlyArray<{ key: string; group: Group; view: SearchView }>;
  parts: readonly SourcePart[];
  wanted: Wanted;
  widest: number;
  /** Both take the key of a result. */
  onEnough: (key: string) => void;
  onMore: (key: string) => void;
}) {
  const { t } = useLingui();
  const bedText = useBedText();
  const dates = useDates();
  const size = bed === undefined ? '' : bedText.size(bed);
  const single = results.length === 1 ? results[0] : undefined;
  const state = ({ key, group, view }: (typeof results)[number]) => (
    <SearchState
      group={group}
      parts={parts}
      wanted={wanted}
      view={view}
      onEnough={() => onEnough(key)}
      onMore={() => onMore(key)}
    />
  );
  return (
    <li className="grid min-w-0 gap-x-10 gap-y-4 border-rule border-t py-4 first:border-t-0 first:pt-0 desk:grid-cols-[20rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <Checkbox isSelected={isSelected} onChange={onSelect}>
          <span className="flex min-w-0 flex-col">
            <span className="break-words font-medium text-label">{profile.name}</span>
            {size !== '' && (
              <span className="text-meta text-muted">
                <Trans>bed {size}</Trans>
              </span>
            )}
          </span>
        </Checkbox>
        {isSelected && (
          <>
            <Select
              layout="stacked"
              label={t`Settings from the file`}
              options={versions.map(({ plate, version }) => ({
                id: version.id,
                label: t`${plate.name}, version ${version.number}`,
                line: dates.format(new Date(version.createdAt), {
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                }),
              }))}
              value={versionId}
              onChange={onVersion}
            />
            {profile.mode !== 'single' && (
              <p className="m-0 text-meta text-muted">
                <Trans>Two heads print this bed at once, so one print gives twice as many.</Trans>
              </p>
            )}
            <SettingsLine state={settings} />
            {single !== undefined && state(single)}
          </>
        )}
      </div>
      {isSelected && results.length > 0 && (
        <div className="flex min-w-0 flex-col gap-6">
          {results.map((result) => (
            <div key={result.key} className="flex min-w-0 flex-col gap-2">
              {single === undefined && (
                <>
                  <h3 className="m-0 font-medium text-body">{result.group.name}</h3>
                  {state(result)}
                </>
              )}
              <Beds
                group={result.group}
                parts={parts}
                wanted={wanted}
                view={result.view}
                widest={widest}
              />
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

function SettingsLine({ state }: { state: SettingsState }) {
  switch (state) {
    case 'ready':
      return null;
    case 'loading':
      return (
        <p role="status" className="m-0 text-muted">
          <Trans>Reading the settings…</Trans>
        </p>
      );
    case 'gone':
      return (
        <Alert tone="error">
          <Trans>This version no longer has its project. Choose another file.</Trans>
        </Alert>
      );
    case 'failed':
      return (
        <Alert tone="error">
          <Trans>Could not load the project. Reload the page.</Trans>
        </Alert>
      );
    default:
      return (
        <Alert tone="error">
          <Trans>The settings of this file cannot be read. Choose another file.</Trans>
        </Alert>
      );
  }
}
