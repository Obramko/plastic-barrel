import { ChevronDown, Search, SettingsAdjust } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import {
  Button as AriaButton,
  Disclosure,
  DisclosurePanel,
  Heading,
  Input,
  Label,
  SearchField,
} from 'react-aria-components';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select } from '../../ui/Select.tsx';
import { ROW, TH } from './bits.tsx';

type SettingsBody =
  paths['/api/plate-versions/{id}/settings']['get']['responses'][200]['content']['application/json'];
type Setting = NonNullable<SettingsBody['settings']>[number];
type Read = SettingsBody & {
  state: 'read';
  profiles: NonNullable<SettingsBody['profiles']>;
  changedFromBase: NonNullable<SettingsBody['changedFromBase']>;
  settings: Setting[];
};

export function versionSettingsQuery(api: Api, versionId: string) {
  return queryOptions({
    queryKey: ['plate-version-settings', versionId],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/plate-versions/{id}/settings', {
        params: { path: { id: versionId } },
      });
      if (data === undefined)
        throw new ApiError('GET /api/plate-versions/{id}/settings', response.status);
      return data;
    },
  });
}

function isRead(body: SettingsBody | undefined): body is Read {
  return body?.state === 'read' && body.settings !== null;
}

/** One key whose value differs between two versions; null for the side that lacks the key. */
export interface SettingsChange {
  key: string;
  before: string | null;
  after: string | null;
}

/** The keys whose values differ from `before` to `after`, by key. */
export function settingsChanges(before: Setting[], after: Setting[]): SettingsChange[] {
  const old = new Map(before.map((entry) => [entry.key, entry.value]));
  const now = new Map(after.map((entry) => [entry.key, entry.value]));
  return [...new Set([...old.keys(), ...now.keys()])]
    .sort()
    .map((key) => ({ key, before: old.get(key) ?? null, after: now.get(key) ?? null }))
    .filter((change) => change.before !== change.after);
}

interface VersionRef {
  id: string;
  number: number;
}

/**
 * The "Settings" button of a row in the versions table and the dialog it opens: the slicer settings
 * the version's file was sliced with (plate version slicer settings design).
 */
export function VersionSettingsButton({
  version,
  versions,
}: {
  version: VersionRef;
  /** Every version of the plate, for the comparison. */
  versions: readonly VersionRef[];
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const number = version.number;
  return (
    <>
      <Button aria-label={t`Slicer settings of version ${number}`} onPress={() => setOpen(true)}>
        <SettingsAdjust size={16} aria-hidden="true" />
        <Trans>Settings</Trans>
      </Button>
      {open && (
        <Modal title={t`Slicer settings, version ${number}`} isOpen onOpenChange={setOpen} wide>
          <VersionSettings version={version} versions={versions} />
        </Modal>
      )}
    </>
  );
}

function VersionSettings({
  version,
  versions,
}: {
  version: VersionRef;
  versions: readonly VersionRef[];
}) {
  const { t } = useLingui();
  const query = useQuery(versionSettingsQuery(useApi(), version.id));
  const body = query.data;
  if (body === undefined) {
    return (
      <p role={query.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {query.isError ? t`Could not load the slicer settings.` : t`Loading the slicer settings…`}
      </p>
    );
  }
  if (!isRead(body)) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <p className="m-0 max-w-prose text-muted">
          {body.state === 'not_written'
            ? t`The slicer did not write its settings into this file.`
            : t`The slicer settings of this version are not known. Its file was deleted before the farm kept settings, or it has not been read yet.`}
        </p>
        {body.objectSettings != null && <ObjectSettings objects={body.objectSettings} />}
      </div>
    );
  }
  const slicer = [body.slicer?.name, body.slicer?.version].filter(Boolean).join(' ');
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-3">
        {slicer !== '' && <p className="m-0 text-muted">{slicer}</p>}
        <Profiles profiles={body.profiles} />
      </div>
      <Comparison version={version} versions={versions} settings={body.settings} />
      <ChangedFromBase settings={body} />
      <AllSettings settings={body.settings} />
      {body.objectSettings == null ? (
        <p className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            Settings changed on single objects in the slicer, such as a brim or supports for one
            part, are not in the file. The slicer project of the version holds them: add it with
            “Add project” on the version’s row.
          </Trans>
        </p>
      ) : (
        <ObjectSettings objects={body.objectSettings} />
      )}
    </div>
  );
}

type ObjectEntry = NonNullable<SettingsBody['objectSettings']>[number];

/**
 * The settings changed on single objects, their parts and ranges of layers, from the version's
 * slicer project (plate version project design, "What changes for people", 6).
 */
function ObjectSettings({ objects }: { objects: ObjectEntry[] }) {
  const { t, i18n } = useLingui();
  const mm = (value: number) => i18n.number(value, { maximumFractionDigits: 2 });
  return (
    <Part title={t`Settings of single objects`}>
      {objects.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>The project changes nothing on single objects of this plate.</Trans>
        </p>
      ) : (
        objects.map((object, index) => {
          const copies = object.copies;
          const name = object.name;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: objects have no id and may share a name; the list never reorders
            <div key={`${object.name}-${index}`} className="flex min-w-0 flex-col gap-2">
              <p className="m-0 font-medium">
                {copies > 1
                  ? t({
                      message: plural(copies, {
                        one: `${name}, # copy`,
                        other: `${name}, # copies`,
                      }),
                    })
                  : object.name}
              </p>
              {object.settings.length > 0 && <KeyList entries={object.settings} />}
              {object.parts.map((part, partIndex) => {
                const partName = part.name;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: parts have no id and may share a name; the list never reorders
                  <div key={`${partName}-${partIndex}`} className="flex flex-col gap-1 pl-4">
                    <p className="m-0 text-muted">{t`Part: ${partName}`}</p>
                    <KeyList entries={part.settings} />
                  </div>
                );
              })}
              {object.layerRanges.map((range) => {
                const from = mm(range.minZ);
                const to = mm(range.maxZ);
                return (
                  <div key={`${range.minZ}-${range.maxZ}`} className="flex flex-col gap-1 pl-4">
                    <p className="m-0 text-muted">{t`Layers from ${from} to ${to} mm`}</p>
                    <KeyList entries={range.settings} />
                  </div>
                );
              })}
            </div>
          );
        })
      )}
    </Part>
  );
}

function Profiles({ profiles }: { profiles: Read['profiles'] }) {
  const { t } = useLingui();
  const rows = [
    { label: t({ context: 'a print profile', message: 'Print' }), profile: profiles.print },
    ...profiles.filaments.map((profile, slot) => ({ label: t`Filament, slot ${slot}`, profile })),
    { label: t`Printer`, profile: profiles.printer },
  ];
  return (
    <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-2 desk:grid-cols-[auto_1fr]">
      {rows.map(({ label, profile }) => {
        const base = profile.base;
        return (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 flex min-w-0 flex-col gap-0.5">
              <span className="break-words font-medium">{profile.name ?? '—'}</span>
              {base !== null && (
                <span className="break-words text-meta text-muted">{t`Based on ${base}`}</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** A heading and a rule inside the dialog; the heading names the region. */
function Part({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3 border-rule border-t pt-4">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <h3 id={id} className="m-0 font-semibold text-label">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Comparison({
  version,
  versions,
  settings,
}: {
  version: VersionRef;
  versions: readonly VersionRef[];
  settings: Setting[];
}) {
  const { t } = useLingui();
  const others = [...versions]
    .filter((other) => other.id !== version.id)
    .sort((a, b) => b.number - a.number);
  const previous = others.find((other) => other.number < version.number) ?? null;
  const [picked, setPicked] = useState(previous?.id ?? '');
  const other = others.find((entry) => entry.id === picked) ?? null;
  const query = useQuery({
    ...versionSettingsQuery(useApi(), picked),
    enabled: other !== null,
  });
  const number = version.number;
  const otherNumber = other?.number ?? 0;
  const options = [
    ...(previous === null ? [{ id: '', label: t`None` }] : []),
    ...others.map((entry) => ({ id: entry.id, label: t`Version ${entry.number}` })),
  ];
  const select =
    others.length === 0 ? null : (
      <Select
        label={t`Compare with`}
        labelSize="small"
        options={options}
        value={picked}
        onChange={setPicked}
      />
    );

  let content: React.ReactNode;
  if (other === null) {
    content = (
      <p className="m-0 text-muted">{t`Version ${number} has no earlier version to compare with.`}</p>
    );
  } else if (query.data === undefined) {
    content = (
      <p role={query.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {query.isError
          ? t`Could not load the settings of version ${otherNumber}.`
          : t`Loading the settings of version ${otherNumber}…`}
      </p>
    );
  } else if (!isRead(query.data)) {
    content = (
      <p className="m-0 text-muted">{t`Version ${otherNumber} has no settings to compare with.`}</p>
    );
  } else {
    const changes =
      other.number < number
        ? settingsChanges(query.data.settings, settings)
        : settingsChanges(settings, query.data.settings);
    const [early, late] = other.number < number ? [otherNumber, number] : [number, otherNumber];
    content =
      changes.length === 0 ? (
        <p className="m-0 text-muted">{t`The same settings as version ${otherNumber}.`}</p>
      ) : (
        <table className="block w-full border-collapse desk:table">
          <thead className="hidden desk:table-header-group">
            <tr>
              <th className={`${TH} desk:w-1/3`}>
                <Trans>Key</Trans>
              </th>
              <th className={TH}>{t`Version ${early}`}</th>
              <th className={TH}>{t`Version ${late}`}</th>
            </tr>
          </thead>
          <tbody className="block border-rule border-t desk:table-row-group desk:border-t-0">
            {changes.map((change) => (
              <tr
                key={change.key}
                className={`block border-rule border-b py-2 desk:table-row desk:border-b-0 desk:py-0 ${ROW}`}
              >
                <td className={`${CELL} mono wrap-anywhere font-medium`}>{change.key}</td>
                <td className={CELL}>
                  <span className={INLINE}>{t`Version ${early}:`}</span>
                  <Value value={change.before} />
                </td>
                <td className={CELL}>
                  <span className={INLINE}>{t`Version ${late}:`}</span>
                  <Value value={change.after} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      );
  }

  return (
    <Part
      title={
        other === null
          ? t`Changed since an earlier version`
          : t`Changed since version ${otherNumber}`
      }
      aside={select}
    >
      {content}
    </Part>
  );
}

const CELL = 'flex flex-wrap items-baseline gap-2 px-3 py-1 align-top desk:table-cell desk:py-2';
const INLINE = 'text-meta text-muted desk:hidden';

function ChangedFromBase({ settings }: { settings: Read }) {
  const { t } = useLingui();
  const values = new Map(settings.settings.map((entry) => [entry.key, entry.value]));
  const { profiles, changedFromBase } = settings;
  const groups = [
    {
      label: t({ context: 'a print profile', message: 'Print' }),
      name: profiles.print.name,
      keys: changedFromBase.print,
    },
    ...changedFromBase.filaments.map((keys, slot) => ({
      label: t`Filament, slot ${slot}`,
      name: profiles.filaments[slot]?.name ?? null,
      keys,
    })),
    { label: t`Printer`, name: profiles.printer.name, keys: changedFromBase.printer },
  ].filter((group) => group.keys.length > 0);
  const entries = (keys: string[]) => keys.map((key) => ({ key, value: values.get(key) ?? null }));
  return (
    <Part title={t`Changed from the base profiles`}>
      {changedFromBase.ungrouped.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 max-w-prose text-muted">
            {t`The slicer did not write which profile each of these keys belongs to.`}
          </p>
          <KeyList entries={entries(changedFromBase.ungrouped)} />
        </div>
      ) : groups.length === 0 ? (
        <p className="m-0 text-muted">{t`The file names no key changed from the base profiles.`}</p>
      ) : (
        groups.map((group) => (
          <div key={group.label} className="flex min-w-0 flex-col gap-1">
            <p className="m-0 font-medium">
              {group.label}
              {group.name !== null && <span className="text-muted">{` · ${group.name}`}</span>}
            </p>
            <KeyList entries={entries(group.keys)} />
          </div>
        ))
      )}
    </Part>
  );
}

function KeyList({
  entries,
}: {
  entries: Array<{ key: string; value: string | null; cut?: boolean }>;
}) {
  return (
    <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-1 desk:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      {entries.map((entry) => (
        <div key={entry.key} className="contents">
          <dt className="mono wrap-anywhere text-muted">{entry.key}</dt>
          <dd className="m-0 min-w-0 pb-1 desk:pb-0">
            <Value value={entry.value} cut={entry.cut ?? false} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AllSettings({ settings }: { settings: Setting[] }) {
  const { t } = useLingui();
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown =
    needle === ''
      ? settings
      : settings.filter(
          (entry) =>
            entry.key.toLowerCase().includes(needle) || entry.value.toLowerCase().includes(needle),
        );
  const count = settings.length;
  return (
    <Disclosure className="group flex min-w-0 flex-col gap-3 border-rule border-t pt-4">
      <Heading level={3} className="m-0">
        <AriaButton
          slot="trigger"
          className="-ml-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 text-left font-semibold text-label text-text outline-brass-hi focus-visible:outline-2"
        >
          <ChevronDown
            size={20}
            aria-hidden="true"
            className="-rotate-90 text-muted group-data-[expanded]:rotate-0"
          />
          {t`All settings (${count})`}
        </AriaButton>
      </Heading>
      <DisclosurePanel role="region">
        <div className="flex flex-col gap-3">
          <SearchField value={search} onChange={setSearch} className="relative max-w-[30rem]">
            <Label className="sr-only">
              <Trans>Find a key or a value</Trans>
            </Label>
            <Input
              placeholder={t`Find a key or a value`}
              className="min-h-11 w-full rounded-control border border-rule bg-field px-3 pl-9 text-text"
            />
            <Search
              size={16}
              aria-hidden="true"
              className="-translate-y-1/2 absolute top-1/2 left-3 text-muted"
            />
          </SearchField>
          {shown.length === 0 ? (
            <p className="m-0 text-muted">{t`No key or value has “${search}”.`}</p>
          ) : (
            <KeyList entries={shown} />
          )}
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}

/**
 * A value as the slicer wrote it, in monospace. One of several lines (start gcode, written with `\n`)
 * shows its first line until the person opens the rest.
 */
function Value({ value, cut = false }: { value: string | null; cut?: boolean }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  if (value === null) return <span className="text-muted">—</span>;
  const lines = value.split(/\\n|\n/);
  const count = lines.length;
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      {value === '' ? (
        <span className="text-muted">
          <Trans>empty</Trans>
        </span>
      ) : (
        <span className="mono whitespace-pre-wrap wrap-anywhere">
          {open ? lines.join('\n') : lines[0]}
        </span>
      )}
      {(count > 1 || cut) && (
        <span className="flex flex-wrap items-center gap-2 text-meta text-muted">
          {count > 1 && (
            <Button variant="quiet" onPress={() => setOpen(!open)} className="-ml-4">
              {open
                ? t`Show the first line`
                : t({
                    message: plural(count, { one: 'Show all # lines', other: 'Show all # lines' }),
                  })}
            </Button>
          )}
          {cut && <span>{t`cut at 64 KiB`}</span>}
        </span>
      )}
    </span>
  );
}
