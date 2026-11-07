import { ArrowRight, Information, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { LoadState } from '../production/bits.tsx';
import {
  FILAMENT_PROFILES_KEY,
  PARTS_KEY,
  PLATES_KEY,
  partsQuery,
  platesQuery,
} from '../production/queries.ts';
import { DistributeChoice } from './DistributeDialog.tsx';
import { groupObjects, type ObjectGroup, useDuration } from './describe.tsx';
import { DiscardDialog } from './FilesNeedingAttention.tsx';
import {
  type ConfirmBody,
  type SlotFeed,
  UPLOADS_KEY,
  type UploadDetail,
  uploadQuery,
} from './queries.ts';

const NEW = 'new';
const NONE = 'none';

/** What the person chose for a group of objects: a part, a new part with its name, or no part. */
interface GroupChoice {
  value: string;
  newName: string;
  /** For a file without objects: how many of the part one print gives. */
  count: number;
}

interface SlotDraft {
  slot: number;
  filamentProfileId: string;
  grams: number;
  feed: SlotFeed;
}

interface Draft {
  profileId: string;
  plateId: string;
  newPlateName: string;
  tags: string;
  groups: Record<string, GroupChoice>;
  slots: SlotDraft[];
  /** Slot per colour of a part, keyed `part:role` or `new:name`; only for files with several slots. */
  roles: Record<string, number>;
  /** Minutes and °C, asked only when the file does not say. */
  minutes: number | null;
  bedTempC: number | null;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The plate of the profile that the file names, as the server matched it or by name. */
function plateFor(detail: UploadDetail, profileId: string): string {
  const proposed = detail.candidates.plates.find((plate) => plate.id === detail.proposal.plateId);
  if (proposed !== undefined && proposed.printerProfileId === profileId) return proposed.id;
  const byName = detail.candidates.plates.find(
    (plate) =>
      plate.printerProfileId === profileId && same(plate.name, detail.proposal.newPlateName),
  );
  return byName?.id ?? NEW;
}

/** Each slot's filament profile by the name the file gives it, within the printer profile. */
function slotsFor(
  detail: UploadDetail,
  profileId: string,
  current: SlotDraft[] | null,
): SlotDraft[] {
  const profiles = detail.candidates.filamentProfiles.filter(
    (p) => p.printerProfileId === profileId,
  );
  const read = detail.analysis.slots;
  if (read.length === 0) {
    return (current ?? [{ slot: 0, filamentProfileId: '', grams: 0, feed: 'tool' }]).map(
      (slot) => ({
        ...slot,
        filamentProfileId: profiles.some((p) => p.id === slot.filamentProfileId)
          ? slot.filamentProfileId
          : '',
      }),
    );
  }
  return read.map((slot, i) => ({
    slot: slot.slot,
    filamentProfileId:
      profiles.find((p) => slot.profileName !== null && same(p.name, slot.profileName))?.id ?? '',
    grams: current?.[i]?.grams ?? slot.grams ?? 0,
    feed: current?.[i]?.feed ?? slot.feed,
  }));
}

function initialDraft(detail: UploadDetail, groups: ObjectGroup[]): Draft {
  const { proposal, candidates } = detail;
  const fromFile =
    proposal.mismatch === null
      ? undefined
      : candidates.profiles.find((p) => same(p.name, proposal.mismatch?.slicedFor ?? ''));
  // Without a match the person picks the profile: a guess would have to be undone.
  const profileId = fromFile?.id ?? proposal.profileId ?? '';
  const choices: Record<string, GroupChoice> = {};
  for (const group of groups) {
    const entry = proposal.objectMap.find((e) => e.object === group.names[0]);
    const known = entry?.partId != null && candidates.parts.some((p) => p.id === entry.partId);
    choices[group.key] = known
      ? { value: entry?.partId ?? NONE, newName: '', count: 1 }
      : entry?.newPartName != null
        ? { value: NEW, newName: entry.newPartName, count: 1 }
        : { value: NONE, newName: '', count: 1 };
  }
  if (groups.length === 0) {
    choices[''] = { value: NEW, newName: proposal.newPlateName, count: 1 };
  }
  return {
    profileId,
    plateId: plateFor(detail, profileId),
    newPlateName: proposal.newPlateName,
    tags: '',
    groups: choices,
    slots: slotsFor(detail, profileId, null),
    roles: {},
    minutes: null,
    bedTempC: null,
  };
}

export interface LinkFileDialogProps {
  uploadId: string;
  /** Called with the version made, or null when the dialog closed without one. */
  onDone: (result: { versionId: string; plateId: string } | null) => void;
}

/**
 * "Link the file" (M2b spec 2.4, screens README 2): the printer profile, the plate or a new plate,
 * which part each group of objects is, the filament slots and, for a file with several slots, which
 * slot prints which colour of each part; filled in from the file, so a right guess takes one click.
 */
export function LinkFileDialog({ uploadId, onDone }: LinkFileDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const detail = useQuery(uploadQuery(api, uploadId));
  const plates = useQuery(platesQuery(api)).data;
  const [spreading, setSpreading] = useState<{ versionId: string; plateId: string } | null>(null);
  if (spreading !== null) {
    return (
      <DistributeChoice
        plateId={spreading.plateId}
        plateName={plates?.find((plate) => plate.id === spreading.plateId)?.name ?? ''}
        onClose={() => onDone(spreading)}
      />
    );
  }
  return (
    <Modal title={t`Link the file`} isOpen wide onOpenChange={(open) => !open && onDone(null)}>
      {detail.data === undefined ? (
        <LoadState failed={detail.isError}>
          <Trans>Loading the file…</Trans>
        </LoadState>
      ) : (
        <LinkForm detail={detail.data} onDone={onDone} onSpread={setSpreading} />
      )}
    </Modal>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col rounded-control border border-rule px-3 py-1.5">
      <span className="text-meta text-muted">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="m-0 border-rule border-b pb-2 font-semibold text-body">{children}</h3>;
}

function LinkForm({
  detail,
  onDone,
  onSpread,
}: {
  detail: UploadDetail;
  onDone: LinkFileDialogProps['onDone'];
  /** Linked, and the person goes on to choose printers. */
  onSpread: (linked: { versionId: string; plateId: string }) => void;
}) {
  const { t } = useLingui();
  const me = useMe().data;
  const autoDistribute = useSettings().data?.effective.filesAutoDistribute === 'on';
  // A file taken from a printer is mostly taken to go to the others (M15).
  const fromPrinter = detail.source === 'printer' && me != null && can(me, 'files.distribute');
  const spreadChoice = fromPrinter && !autoDistribute;
  const spread = useRef(false);
  const api = useApi();
  const queryClient = useQueryClient();
  const duration = useDuration();
  const parts = useQuery(partsQuery(api)).data;
  const plates = useQuery(platesQuery(api)).data;
  const { analysis, proposal, candidates } = detail;
  const groups = useMemo(() => groupObjects(analysis.objects), [analysis.objects]);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(detail, groups));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: any change of the draft clears the last refusal.
  useEffect(() => setError(null), [draft]);

  const profile = candidates.profiles.find((p) => p.id === draft.profileId);
  const profileName = profile?.name ?? '';
  const plate = candidates.plates.find((p) => p.id === draft.plateId) ?? null;
  const nextNumber = (plate?.newest?.number ?? 0) + 1;
  const filamentProfiles = candidates.filamentProfiles.filter(
    (p) => p.printerProfileId === draft.profileId,
  );

  function setProfile(profileId: string) {
    setDraft((d) => ({
      ...d,
      profileId,
      plateId: plateFor(detail, profileId),
      slots: slotsFor(detail, profileId, d.slots),
    }));
  }
  const setGroup = (key: string, change: Partial<GroupChoice>) =>
    setDraft((d) => {
      const before = d.groups[key] ?? { value: NONE, newName: '', count: 1 };
      return { ...d, groups: { ...d.groups, [key]: { ...before, ...change } } };
    });
  const setSlot = (index: number, change: Partial<SlotDraft>) =>
    setDraft((d) => ({
      ...d,
      slots: d.slots.map((s, i) => (i === index ? { ...s, ...change } : s)),
    }));

  /** The colours of the parts the version will yield, each with the slot that prints it. */
  const colourRows = useMemo(() => {
    if (draft.slots.length < 2) return [];
    const newest = plates?.find((p) => p.id === draft.plateId)?.versions.at(-1);
    const rows: Array<{ key: string; label: string; slot: number }> = [];
    const seen = new Set<string>();
    for (const choice of Object.values(draft.groups)) {
      if (choice.value === NONE) continue;
      if (choice.value === NEW) {
        const name = choice.newName.trim();
        if (name === '' || seen.has(`new:${name}`)) continue;
        seen.add(`new:${name}`);
        rows.push({ key: `new:${name}`, label: name, slot: 0 });
        continue;
      }
      const part = parts?.find((p) => p.id === choice.value);
      if (part === undefined || seen.has(part.id)) continue;
      seen.add(part.id);
      for (const role of part.roles) {
        const before = newest?.roles.find((r) => r.partId === part.id && r.roleId === role.id);
        rows.push({
          key: `${part.id}:${role.id}`,
          label: role.name === '' ? part.name : `${part.name}, ${role.name}`,
          slot:
            before?.slot ?? draft.slots[Math.min(role.position, draft.slots.length - 1)]?.slot ?? 0,
        });
      }
    }
    return rows.map((row) => ({ ...row, slot: draft.roles[row.key] ?? row.slot }));
  }, [draft, parts, plates]);

  const objectEntries = (): ConfirmBody['objects'] => {
    if (groups.length === 0) {
      const choice = draft.groups[''];
      if (choice === undefined || choice.value === NONE) return [];
      return [
        choice.value === NEW
          ? { object: '', newPart: { name: choice.newName.trim() }, count: choice.count }
          : { object: '', partId: choice.value, count: choice.count },
      ];
    }
    return analysis.objects.map(({ name }) => {
      const group = groups.find((g) => g.names.includes(name));
      const choice = group === undefined ? undefined : draft.groups[group.key];
      if (choice === undefined || choice.value === NONE) return { object: name, partId: null };
      if (choice.value === NEW) return { object: name, newPart: { name: choice.newName.trim() } };
      return { object: name, partId: choice.value };
    });
  };

  const missingName = Object.values(draft.groups).some(
    (g) => g.value === NEW && g.newName.trim() === '',
  );
  const missingProfile = draft.slots.some((s) => s.filamentProfileId === '');
  const blocked =
    draft.profileId === '' ||
    missingName ||
    missingProfile ||
    (draft.plateId === NEW && draft.newPlateName.trim() === '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    const body: ConfirmBody = {
      profileId: draft.profileId,
      plate:
        draft.plateId === NEW
          ? {
              name: draft.newPlateName.trim(),
              requiredTags: draft.tags
                .split(',')
                .map((tag) => tag.trim())
                .filter((tag) => tag !== ''),
            }
          : { id: draft.plateId },
      objects: objectEntries(),
      ...(colourRows.length === 0
        ? {}
        : {
            roles: colourRows.map((row) =>
              row.key.startsWith('new:')
                ? { newPart: row.key.slice(4), slot: row.slot }
                : {
                    partId: row.key.split(':')[0] ?? '',
                    roleId: row.key.split(':')[1] ?? '',
                    slot: row.slot,
                  },
            ),
          }),
      slots: draft.slots,
      durationS:
        analysis.printTimeS ?? (draft.minutes === null ? null : Math.round(draft.minutes * 60)),
      bedTempC: analysis.slots[0]?.firstLayerBedC ?? draft.bedTempC,
    };
    setPending(true);
    try {
      const { data, error: refused } = await api.POST('/api/uploads/{id}/confirm', {
        params: { path: { id: detail.id } },
        body,
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`Could not link the file.`);
        return;
      }
      await Promise.all(
        [UPLOADS_KEY, PLATES_KEY, PARTS_KEY, FILAMENT_PROFILES_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      const linked = { versionId: data.id, plateId: data.plateId };
      if (spread.current) onSpread(linked);
      else onDone(linked);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const slicer = analysis.slicer.name ?? t`unknown`;
  const bed = analysis.slots[0]?.firstLayerBedC ?? null;
  const unknown = analysis.slicer.family === 'unknown';
  const objectCount = analysis.objects.length;
  const found = t({ message: plural(objectCount, { one: '# object', other: '# objects' }) });
  const plateOptions = [
    ...candidates.plates
      .filter((p) => p.printerProfileId === draft.profileId)
      .map((p) => {
        const name = p.name;
        const next = (p.newest?.number ?? 0) + 1;
        return { id: p.id, label: t`${name}: version ${next}` };
      }),
    { id: NEW, label: t`A new plate` },
  ];
  const profileHint =
    proposal.mismatch !== null
      ? t`From the file. ${proposal.mismatch.sentThrough} would refuse it.`
      : detail.source === 'slicer'
        ? t`From the slicer address the file came through.`
        : proposal.profileId !== null && proposal.profileId === draft.profileId
          ? t`The only profile whose model and nozzle match the file.`
          : undefined;
  const previous = plate?.newest ?? null;

  return (
    // Inside the dialog every field label takes the size of a group's, below the dialog's title.
    <InGroupContext.Provider value>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <span className="mono -mt-3 break-all text-muted">{detail.originalName}</span>
        {proposal.mismatch !== null && (
          <Alert tone="error">
            <strong>
              {t`Sliced for ${proposal.mismatch.slicedFor}, sent through ${proposal.mismatch.sentThrough}.`}
            </strong>{' '}
            {t`A file prints only on printers of the profile it was sliced for. Check the profile, or slice it again for ${proposal.mismatch.sentThrough}.`}
          </Alert>
        )}
        <div className="flex flex-wrap items-start gap-3">
          {detail.thumbnailUrl !== null && (
            <figure className="m-0 flex flex-col gap-1">
              <img
                src={detail.thumbnailUrl}
                alt={t`The file’s thumbnail`}
                className="size-30 rounded-control border border-rule bg-field object-contain"
              />
              <figcaption className="text-meta text-muted" aria-hidden="true">
                {t`Picture from the file`}
              </figcaption>
            </figure>
          )}
          {unknown ? (
            <div className="min-w-0 flex-1">
              <Alert tone="info">
                {detail.thumbnailUrl === null
                  ? t`The file does not say which slicer made it. The manager found ${found}; fill in the rest.`
                  : t`The file does not say which slicer made it. The manager found ${found} and a picture; fill in the rest.`}
              </Alert>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Fact label={t`Slicer`} value={slicer} />
              {proposal.mismatch !== null && (
                <Fact label={t`Printer in the file`} value={proposal.mismatch.slicedFor} />
              )}
              {analysis.printTimeS !== null && (
                <Fact label={t`Print time`} value={duration(analysis.printTimeS)} />
              )}
              {bed !== null && <Fact label={t`Bed`} value={t`${bed} °C`} />}
              <Fact label={t`Objects`} value={String(objectCount)} />
              <Fact label={t`Slots`} value={String(analysis.slots.length)} />
            </div>
          )}
        </div>

        <div className="grid gap-4 desk:grid-cols-2">
          <Select
            layout="stacked"
            label={t`Printer profile`}
            options={[
              ...(draft.profileId === '' ? [{ id: '', label: t`Choose…` }] : []),
              ...candidates.profiles.map((p) => ({ id: p.id, label: p.name })),
            ]}
            value={draft.profileId}
            onChange={setProfile}
            {...(profileHint === undefined ? {} : { description: profileHint })}
          />
          <Select
            layout="stacked"
            label={t`Plate`}
            options={plateOptions}
            value={draft.plateId}
            onChange={(plateId) => setDraft((d) => ({ ...d, plateId }))}
            description={
              plate !== null
                ? t`Matched by the file name. New prints use version ${nextNumber}; queued and running ones keep version ${nextNumber - 1}.`
                : profileName === ''
                  ? undefined
                  : t`${profileName} has no plate with this name.`
            }
          />
        </div>
        {draft.plateId === NEW && (
          <div className="grid gap-4 desk:grid-cols-2">
            <TextField
              label={t`Name of the new plate`}
              description={t`From the file name.`}
              value={draft.newPlateName}
              onChange={(newPlateName) => setDraft((d) => ({ ...d, newPlateName }))}
              isRequired
            />
            <TextField
              label={t`Tags a printer must have`}
              description={t`Separate tags with commas.`}
              value={draft.tags}
              onChange={(tags) => setDraft((d) => ({ ...d, tags }))}
            />
          </div>
        )}
        {(analysis.printTimeS === null || bed === null) && (
          <div className="grid gap-4 desk:grid-cols-2">
            {analysis.printTimeS === null && (
              <NumberField
                label={t`Print time, minutes`}
                minValue={0}
                maxValue={100000}
                incrementLabel={t`One minute more`}
                decrementLabel={t`One minute less`}
                value={draft.minutes}
                placeholder="—"
                onChange={(minutes: number | null) => setDraft((d) => ({ ...d, minutes }))}
                description={t`Without it the scheduler cannot plan this plate.`}
              />
            )}
            {bed === null && (
              <NumberField
                label={t`Bed temperature, first layer, °C`}
                minValue={0}
                maxValue={200}
                incrementLabel={t`One degree more`}
                decrementLabel={t`One degree less`}
                value={draft.bedTempC}
                placeholder="—"
                onChange={(bedTempC: number | null) => setDraft((d) => ({ ...d, bedTempC }))}
              />
            )}
          </div>
        )}

        <section className="flex flex-col gap-2">
          <Heading>
            <Trans>Which part is each object</Trans>
          </Heading>
          {(groups.length === 0
            ? [{ key: '', label: t`The whole plate`, names: [] as string[] }]
            : groups
          ).map((group) => {
            const choice = draft.groups[group.key] ?? { value: NONE, newName: '', count: 1 };
            const count = group.names.length;
            const before =
              previous?.objects.filter((o) => groupObjects([o])[0]?.key === group.key) ?? [];
            const version = previous?.number ?? 0;
            const hint =
              choice.value === NEW
                ? t`Made when you link the file.`
                : previous !== null && before.length > 0 && before.length !== count
                  ? t`Version ${version} had ${before.length} of them. This file has ${count}.`
                  : previous !== null &&
                      before.length > 0 &&
                      before[0]?.partId === (choice.value === NONE ? null : choice.value)
                    ? t`As in version ${version}.`
                    : undefined;
            const options = [
              ...candidates.parts.map((p) => ({
                id: p.id,
                label: groups.length === 0 ? p.name : `${p.name} ×${count}`,
              })),
              { id: NEW, label: t`New part…` },
              { id: NONE, label: t`Not a part` },
            ];
            return (
              <div
                key={group.key}
                className="grid gap-2 border-rule border-b py-2 desk:grid-cols-[1fr_auto_1.6fr] desk:items-start"
              >
                <div className="flex flex-col pt-2">
                  <span className="mono break-all">{group.label}</span>
                  {count > 1 && (
                    <span className="text-meta text-muted">{t`${count} objects with the same name`}</span>
                  )}
                </div>
                <ArrowRight
                  size={16}
                  aria-hidden="true"
                  className="mt-3.5 hidden text-muted desk:block"
                />
                <div className="flex flex-col gap-2">
                  <Select
                    layout="stacked"
                    label={t`Part for ${group.label}`}
                    labelHidden
                    options={options}
                    value={choice.value}
                    onChange={(value) => setGroup(group.key, { value })}
                    {...(hint === undefined ? {} : { description: hint })}
                  />
                  {choice.value === NEW && (
                    <TextField
                      label={t`Name of the new part`}
                      value={choice.newName}
                      onChange={(newName) => setGroup(group.key, { newName })}
                      isRequired
                    />
                  )}
                  {groups.length === 0 && choice.value !== NONE && (
                    <NumberField
                      label={t`How many one print gives`}
                      minValue={1}
                      maxValue={1000}
                      incrementLabel={t`One more`}
                      decrementLabel={t`One fewer`}
                      value={choice.count}
                      onChange={(value) => setGroup(group.key, { count: value })}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </section>

        <section className="flex flex-col gap-2">
          <Heading>
            <Trans>Filament slots</Trans>
          </Heading>
          {draft.slots.map((slot, index) => {
            const number = slot.slot + 1;
            return (
              <div
                key={slot.slot}
                className="grid grid-cols-2 items-end gap-2 desk:grid-cols-[auto_2fr_1fr_1.4fr]"
              >
                <span className="col-span-2 inline-flex h-8 w-fit items-center rounded-full border border-rule px-3 text-meta text-muted desk:col-span-1 desk:mb-1.5">
                  {t`Slot ${number}`}
                </span>
                <Select
                  layout="stacked"
                  className="col-span-2 desk:col-span-1"
                  labelSize="small"
                  label={t`Filament profile`}
                  options={[
                    ...(slot.filamentProfileId === '' ? [{ id: '', label: t`Choose…` }] : []),
                    ...filamentProfiles.map((p) => ({ id: p.id, label: p.name })),
                  ]}
                  value={slot.filamentProfileId}
                  onChange={(filamentProfileId) => setSlot(index, { filamentProfileId })}
                />
                <NumberField
                  labelSize="small"
                  label={t`Grams`}
                  minValue={0}
                  maxValue={100000}
                  step={0.1}
                  incrementLabel={t`One gram more`}
                  decrementLabel={t`One gram less`}
                  value={slot.grams}
                  onChange={(grams) => setSlot(index, { grams })}
                />
                <Select
                  layout="stacked"
                  labelSize="small"
                  label={t`How it is fed`}
                  options={[
                    { id: 'tool', label: t`its own tool` },
                    { id: 'pause', label: t`change at a pause` },
                    { id: 'unit', label: t`multi-material unit` },
                  ]}
                  value={slot.feed}
                  onChange={(feed) => setSlot(index, { feed: feed as SlotFeed })}
                />
              </div>
            );
          })}
          {analysis.slots.length === 0 && (
            <Button
              variant="quiet"
              className="self-start"
              onPress={() =>
                setDraft((d) => ({
                  ...d,
                  slots: [
                    ...d.slots,
                    { slot: d.slots.length, filamentProfileId: '', grams: 0, feed: 'tool' },
                  ],
                }))
              }
            >
              <Trans>Add a slot</Trans>
            </Button>
          )}
          {profileName !== '' && (
            <p className="m-0 text-meta text-muted">
              {missingProfile
                ? t`Choose a filament profile of ${profileName} for each slot.`
                : t`Read from the file. The filament profile belongs to ${profileName}.`}
            </p>
          )}
        </section>

        {colourRows.length > 0 && (
          <section className="flex flex-col gap-2">
            <Heading>
              <Trans>Which slot prints which colour of the part</Trans>
            </Heading>
            {colourRows.map((row) => (
              <div
                key={row.key}
                className="grid gap-2 border-rule border-b py-2 desk:grid-cols-[1fr_auto_1.6fr] desk:items-center"
              >
                <span className="font-medium">{row.label}</span>
                <ArrowRight size={16} aria-hidden="true" className="hidden text-muted desk:block" />
                <Select
                  layout="stacked"
                  label={t`Slot for ${row.label}`}
                  labelHidden
                  options={draft.slots.map((s) => {
                    const number = s.slot + 1;
                    return { id: String(s.slot), label: t`Slot ${number}` };
                  })}
                  value={String(row.slot)}
                  onChange={(value) =>
                    setDraft((d) => ({ ...d, roles: { ...d.roles, [row.key]: Number(value) } }))
                  }
                />
              </div>
            ))}
          </section>
        )}

        {error !== null && <Alert tone="error">{error}</Alert>}
        {fromPrinter && (
          <Alert tone="info">
            {autoDistribute
              ? t`The printer keeps its own file. The version goes to the other printers by itself.`
              : t`The printer keeps its own file. “Link and distribute” opens the choice of printers.`}
          </Alert>
        )}
        <div className="flex flex-col-reverse gap-3 desk:flex-row desk:items-center desk:justify-between">
          <Button variant="quietDanger" onPress={() => setDiscarding(true)}>
            <TrashCan size={16} aria-hidden="true" />
            <Trans>Discard the file</Trans>
          </Button>
          <div className="flex items-center justify-end gap-2">
            <Button variant="quiet" onPress={() => onDone(null)}>
              <Trans>Cancel</Trans>
            </Button>
            {spreadChoice ? (
              <>
                <Button
                  type="submit"
                  variant="plain"
                  isDisabled={blocked}
                  isPending={pending}
                  onPress={() => {
                    spread.current = false;
                  }}
                >
                  <Trans>Link only</Trans>
                </Button>
                <Button
                  type="submit"
                  variant="brass"
                  isDisabled={blocked}
                  isPending={pending}
                  onPress={() => {
                    spread.current = true;
                  }}
                >
                  <Trans>Link and distribute…</Trans>
                </Button>
              </>
            ) : (
              <Button type="submit" variant="brass" isDisabled={blocked} isPending={pending}>
                {fromPrinter
                  ? t`Link`
                  : draft.plateId === NEW
                    ? t`Create the plate`
                    : t`Create version ${nextNumber}`}
              </Button>
            )}
          </div>
        </div>
        {blocked && (
          <p className="m-0 flex items-center gap-1.5 text-meta text-muted">
            <Information size={14} aria-hidden="true" />
            {draft.profileId === ''
              ? t`Choose the printer profile the file was sliced for.`
              : missingProfile
                ? t`Choose a filament profile for each slot.`
                : t`Name each new part and the new plate.`}
          </p>
        )}
        <DiscardDialog
          upload={discarding ? detail : null}
          onClose={() => setDiscarding(false)}
          onDiscard={async (upload) => {
            const { error: refused } = await api.POST('/api/uploads/{id}/discard', {
              params: { path: { id: upload.id } },
            });
            if (refused !== undefined)
              return errorMessage(refused) ?? t`Could not discard the file.`;
            await queryClient.invalidateQueries({ queryKey: UPLOADS_KEY });
            onDone(null);
            return null;
          }}
        />
      </form>
    </InGroupContext.Provider>
  );
}
