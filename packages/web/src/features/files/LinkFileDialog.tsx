import { ArrowRight, Information, TrashCan } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ToggleButton } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { BedPicture } from '../bed/BedPicture.tsx';
import { type OneOffChoice, PrinterChooser } from '../printing/PrinterChooser.tsx';
import { LoadState } from '../production/bits.tsx';
import { ClearsItselfTick } from '../production/ClearsItselfTick.tsx';
import { shownVersion } from '../production/currentVersion.ts';
import { PartSelect } from '../production/PartSelect.tsx';
import {
  FILAMENT_PROFILES_KEY,
  PARTS_KEY,
  PLATES_KEY,
  PRODUCTS_KEY,
  partsQuery,
  platesQuery,
  productsQuery,
} from '../production/queries.ts';
import { DistributeChoice } from './DistributeDialog.tsx';
import { groupObjects, type ObjectGroup, useDuration } from './describe.tsx';
import { DiscardDialog } from './FilesNeedingAttention.tsx';
import {
  confirmProducts,
  type FilePart,
  initialProducts,
  nameProducts,
  type Product,
  type ProductDraft,
} from './linkProducts.ts';
import {
  addPick,
  applyPicks,
  carryChoices,
  numbersText,
  type ObjectPick,
  type ObjectRow,
  proposalPicks,
  removePick,
} from './objectGroups.ts';
import { AskPartAi, type PartHint, PartHintLine, usePartHints } from './PartHints.tsx';
import { PlateCombo, type PlateSection } from './PlateCombo.tsx';
import { PlateNameChoice, usePlateName } from './PlateNameChoice.tsx';
import { ProductCards } from './ProductCards.tsx';
import {
  type ConfirmBody,
  type SlotFeed,
  UPLOADS_KEY,
  type UploadDetail,
  uploadQuery,
} from './queries.ts';
import { SLICER_LINKS_KEY, useSlicerPlateLabel } from './SlicerLinks.tsx';
import { UploadProjectField } from './VersionProjectLazy.tsx';

const NEW = 'new';
/** The plate choice that keeps the file as a one-off file, with no plate (plain printing 4.3). */
const ONCE = 'once';
const NONE = 'none';
/** A group that is the new part of another group: `as:<group key>`. */
const AS = 'as:';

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

/** A group's choice with `as:` followed to the new part it stands for. */
function resolved(choice: GroupChoice, groups: Draft['groups']): GroupChoice {
  if (!choice.value.startsWith(AS)) return choice;
  const source = groups[choice.value.slice(AS.length)];
  return source === undefined ? choice : { ...choice, value: NEW, newName: source.newName };
}

/**
 * The plate the person came from, `wanted`, else the one the server matched. Without one it is a new plate: the server compared the file with every
 * plate of its profile. Only another profile, which it did not look at, is searched by name.
 */
function plateFor(detail: UploadDetail, profileId: string, wanted: string | null): string {
  const asked = detail.candidates.plates.find((plate) => plate.id === wanted);
  if (asked?.printerProfileId === profileId) return asked.id;
  const proposed = detail.candidates.plates.find((plate) => plate.id === detail.proposal.plateId);
  if (proposed !== undefined && proposed.printerProfileId === profileId) return proposed.id;
  if (profileId === detail.proposal.profileId) return NEW;
  const byName = detail.candidates.plates.filter(
    (plate) =>
      plate.printerProfileId === profileId && same(plate.name, detail.proposal.newPlateName),
  );
  return byName.length === 1 ? (byName[0]?.id ?? NEW) : NEW;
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

function initialDraft(
  detail: UploadDetail,
  groups: readonly ObjectGroup[],
  wanted: string | null,
): Draft {
  const { proposal, candidates } = detail;
  const fromFile =
    proposal.mismatch === null
      ? undefined
      : candidates.profiles.find((p) => same(p.name, proposal.mismatch?.slicedFor ?? ''));
  const asked = candidates.plates.find((plate) => plate.id === wanted);
  // Without a match the person picks the profile: a guess would have to be undone.
  const profileId = fromFile?.id ?? proposal.profileId ?? asked?.printerProfileId ?? '';
  const choices: Record<string, GroupChoice> = {};
  for (const group of groups) {
    const entry = proposal.objectMap.find((e) => e.object === group.names[0]);
    const known = entry?.partId != null && candidates.parts.some((p) => p.id === entry.partId);
    const twin = Object.entries(choices).find(
      ([, choice]) =>
        choice.value === NEW &&
        entry?.newPartName != null &&
        same(choice.newName, entry.newPartName),
    );
    choices[group.key] = known
      ? { value: entry?.partId ?? NONE, newName: '', count: 1 }
      : twin !== undefined
        ? { value: `${AS}${twin[0]}`, newName: '', count: 1 }
        : entry?.newPartName != null
          ? { value: NEW, newName: entry.newPartName, count: 1 }
          : { value: NONE, newName: '', count: 1 };
  }
  if (groups.length === 0) {
    choices[''] = { value: NEW, newName: proposal.newPlateName, count: 1 };
  }
  return {
    profileId,
    plateId: plateFor(detail, profileId, wanted),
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
  /** The plate whose page the file was added on: it is proposed first. */
  plateId?: string;
  /** Called with the version made, or null when the dialog closed without one. */
  onDone: (result: { versionId: string; plateId: string } | null) => void;
}

/**
 * "Link the file" (M2b spec 2.4, screens README 2): the printer profile, the plate or a new plate,
 * which part each group of objects is, the filament slots and, for a file with several slots, which
 * slot prints which colour of each part; filled in from the file, so a right guess takes one click.
 */
export function LinkFileDialog({ uploadId, plateId, onDone }: LinkFileDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const detail = useQuery(uploadQuery(api, uploadId));
  const plates = useQuery(platesQuery(api)).data;
  const [spreading, setSpreading] = useState<{ versionId: string; plateId: string } | null>(null);
  const [printingOnce, setPrintingOnce] = useState<OneOffChoice | null>(null);
  if (printingOnce !== null) {
    const name = printingOnce.name;
    return (
      <PrinterChooser
        title={t`Print ${name} once`}
        upload={printingOnce}
        onClose={() => onDone(null)}
      />
    );
  }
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
        <LinkForm
          detail={detail.data}
          plateId={plateId ?? null}
          onDone={onDone}
          onSpread={setSpreading}
          onPrintOnce={setPrintingOnce}
        />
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
  plateId,
  onDone,
  onSpread,
  onPrintOnce,
}: {
  detail: UploadDetail;
  /** The plate the file was added for; null when it was added for none. */
  plateId: string | null;
  onDone: LinkFileDialogProps['onDone'];
  /** Linked, and the person goes on to choose printers. */
  onSpread: (linked: { versionId: string; plateId: string }) => void;
  /** Kept as a one-off file, and the person goes on to choose a printer. */
  onPrintOnce: (file: OneOffChoice) => void;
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
  const allProducts = useQuery(productsQuery(api)).data;
  const canManage = me != null && can(me, 'catalog.manage');
  const canStart = me != null && can(me, 'prints.start');
  const { analysis, proposal, candidates } = detail;
  // Objects picked on the bed get rows of their own; the proposal's split of a name opens as picks.
  const [picks, setPicks] = useState<ObjectPick[]>(() =>
    proposalPicks(analysis.objects, proposal.objectMap),
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const groups = useMemo(() => applyPicks(analysis.objects, picks), [analysis.objects, picks]);
  const onTheBed = analysis.objects.some((object) => object.outline !== null);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(detail, groups, plateId));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  // Ticked when the send asked for the link or one exists (OrcaSlicer plugin design, "Remember").
  const [remember, setRemember] = useState(
    detail.slicerPlate !== null && (detail.slicerPlate.remember || detail.slicerLink !== null),
  );
  const slicerPlateLabel = useSlicerPlateLabel();
  // biome-ignore lint/correctness/useExhaustiveDependencies: any change of the draft clears the last refusal.
  useEffect(() => setError(null), [draft]);

  const profile = candidates.profiles.find((p) => p.id === draft.profileId);
  const profileName = profile?.name ?? '';
  const plate = candidates.plates.find((p) => p.id === draft.plateId) ?? null;
  const once = draft.plateId === ONCE;
  // Ticked for a new plate as the send asked; a plate that exists stays what it was made as.
  const [serviceWish, setServiceWish] = useState(detail.slicerPlate?.service === true);
  /** A service plate yields no parts (plain printing 9), so nothing maps to a part or product. */
  const service = draft.plateId === NEW ? serviceWish : plate?.service === true;
  /** Whether the code takes the parts off: the tick once touched, else what the plate says. */
  const [clearsWish, setClearsWish] = useState<boolean | null>(null);
  const clearsItself = clearsWish ?? plate?.clearsItself === true;
  /** A plate that exists changes by whoever manages the catalog, as on its page. */
  const setsClears = plate === null || canManage;
  const nextNumber = plate?.nextNumber ?? 1;
  const filamentProfiles = candidates.filamentProfiles.filter(
    (p) => p.printerProfileId === draft.profileId,
  );

  function setProfile(profileId: string) {
    setDraft((d) => ({
      ...d,
      profileId,
      plateId: plateFor(detail, profileId, plateId),
      slots: slotsFor(detail, profileId, d.slots),
    }));
  }
  /** Changes the picks and carries each row's part over to the rows that follow from them. */
  const changePicks = (next: ObjectPick[]) => {
    const after = applyPicks(analysis.objects, next);
    setDraft((d) => {
      const carried = carryChoices(
        groups,
        after,
        d.groups,
        { value: NONE, newName: '', count: 1 },
        { newValue: NEW, asPrefix: AS },
      );
      // A row that is another row's new part names nothing itself; "New part…" then starts empty.
      for (const [key, choice] of Object.entries(carried)) {
        if (choice.value.startsWith(AS)) carried[key] = { ...choice, newName: '' };
      }
      return { ...d, groups: carried };
    });
    setPicks(next);
    setPicked(new Set());
  };
  const togglePicked = (name: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const pickedNames = analysis.objects.map(({ name }) => name).filter((name) => picked.has(name));

  const setGroup = (key: string, change: Partial<GroupChoice>) =>
    setDraft((d) => {
      const before = d.groups[key] ?? { value: NONE, newName: '', count: 1 };
      const after = { ...before, ...change };
      const groupChoices = { ...d.groups, [key]: after };
      // A group that stops being a new part takes the groups that were that part with it.
      if (after.value !== NEW) {
        for (const [other, choice] of Object.entries(groupChoices)) {
          if (choice.value === `${AS}${key}`)
            groupChoices[other] = { ...choice, value: after.value };
        }
      }
      return { ...d, groups: groupChoices };
    });
  const hints = usePartHints(detail.id);
  const askable =
    detail.partSuggestionsBy != null &&
    proposal.objectMap.some((entry) => entry.newPartName !== null);
  /** What taking a hint would make of a row: a new part another row makes already is that row's. */
  const hinted = (key: string, hint: PartHint): Partial<GroupChoice> => {
    if (hint.kind === 'part') return { value: hint.partId ?? NONE };
    if (hint.kind !== 'new_part') return { value: NONE };
    const newName = hint.newPartName ?? '';
    const twin = Object.entries(draft.groups).find(
      ([other, choice]) => other !== key && choice.value === NEW && same(choice.newName, newName),
    );
    return twin === undefined ? { value: NEW, newName } : { value: `${AS}${twin[0]}` };
  };
  const setSlot = (index: number, change: Partial<SlotDraft>) =>
    setDraft((d) => ({
      ...d,
      slots: d.slots.map((s, i) => (i === index ? { ...s, ...change } : s)),
    }));

  /** The colours of the parts the version will yield, each with the slot that prints it. */
  const colourRows = useMemo(() => {
    if (draft.slots.length < 2 || service) return [];
    const chosen = plates?.find((p) => p.id === draft.plateId);
    const newest = chosen === undefined ? undefined : shownVersion(chosen);
    const rows: Array<{ key: string; label: string; slot: number }> = [];
    const seen = new Set<string>();
    for (const raw of Object.values(draft.groups)) {
      const choice = resolved(raw, draft.groups);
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
  }, [draft, parts, plates, service]);

  const objectEntries = (): ConfirmBody['objects'] => {
    if (service) {
      return groups.length === 0
        ? []
        : analysis.objects.map(({ name }) => ({ object: name, partId: null }));
    }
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
      const raw = group === undefined ? undefined : draft.groups[group.key];
      const choice = raw === undefined ? undefined : resolved(raw, draft.groups);
      if (choice === undefined || choice.value === NONE) return { object: name, partId: null };
      if (choice.value === NEW) return { object: name, newPart: { name: choice.newName.trim() } };
      return { object: name, partId: choice.value };
    });
  };

  const missingName =
    !service && Object.values(draft.groups).some((g) => g.value === NEW && g.newName.trim() === '');
  const missingProfile = draft.slots.some((s) => s.filamentProfileId === '');

  /** The parts the file prints, a part of several groups once with their counts added. */
  const fileParts = useMemo(() => {
    const found = new Map<string, FilePart>();
    if (service) return [];
    const rows = groups.length === 0 ? [{ key: '', names: [''] }] : groups;
    for (const group of rows) {
      const raw = draft.groups[group.key];
      if (raw === undefined) continue;
      const source = raw.value.startsWith(AS) ? raw.value.slice(AS.length) : group.key;
      const value = raw.value.startsWith(AS) ? NEW : raw.value;
      if (value === NONE) continue;
      const newName = draft.groups[source]?.newName.trim() ?? '';
      if (value === NEW && newName === '') continue;
      const key = value === NEW ? `g:${source}` : `p:${value}`;
      const count = groups.length === 0 ? raw.count : group.names.length;
      const before = found.get(key);
      const name =
        value === NEW ? newName : (candidates.parts.find((p) => p.id === value)?.name ?? '');
      found.set(key, {
        key,
        name,
        count: (before?.count ?? 0) + count,
        partId: value === NEW ? null : value,
      });
    }
    return [...found.values()];
  }, [groups, draft.groups, candidates.parts, service]);
  const products = useMemo<Product[]>(
    () => (allProducts ?? []).filter((product) => !product.archived),
    [allProducts],
  );
  const [touchedProducts, setProducts] = useState<ProductDraft | null>(null);
  const productDraft = touchedProducts ?? initialProducts(fileParts, products);
  const partNames = useMemo(
    () => new Map((parts ?? []).map((part) => [part.id, part.name])),
    [parts],
  );
  const pick = usePlateName({
    parts: fileParts.map(({ name, count }) => ({ name, count })),
    products: nameProducts(productDraft, fileParts, products, partNames),
    fileName: proposal.newPlateName,
    facts: {
      model: profile?.modelName ?? '',
      profile: profileName,
      nozzleDiameters: profile?.nozzleDiameters ?? [],
      nozzleType: profile?.nozzleType ?? null,
      materials: draft.slots.flatMap(
        (slot) => filamentProfiles.find((p) => p.id === slot.filamentProfileId)?.material ?? [],
      ),
    },
  });
  const taken = candidates.plates.find(
    (p) => p.printerProfileId === draft.profileId && same(p.name, pick.name),
  );
  const newParts = fileParts.some((part) => part.partId === null);
  const blocked =
    !once &&
    (draft.profileId === '' ||
      missingName ||
      missingProfile ||
      (draft.plateId === NEW && pick.name.trim() === ''));

  async function removeLink(id: string) {
    setError(null);
    try {
      const { error: refused, response } = await api.DELETE('/api/slicer-plate-links/{id}', {
        params: { path: { id } },
      });
      if (!response.ok) {
        setError(errorMessage(refused) ?? t`Could not remove the link.`);
        return;
      }
      setRemember(false);
      await Promise.all(
        [[...UPLOADS_KEY, 'one', detail.id], SLICER_LINKS_KEY].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    }
  }

  /** Print once: the file stays as a one-off file, then its printers for a person who starts prints. */
  async function keepOneOff() {
    setPending(true);
    try {
      const { data, error: refused } = await api.POST('/api/uploads/{id}/one-off', {
        params: { path: { id: detail.id } },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`Could not keep the file as a one-off file.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: UPLOADS_KEY });
      if (!canStart) {
        onDone(null);
        return;
      }
      const profileId = data.proposal.profileId;
      onPrintOnce({
        id: data.id,
        name: data.originalName,
        thumbnailUrl: data.thumbnailUrl,
        profileId,
        profileName: candidates.profiles.find((p) => p.id === profileId)?.name ?? null,
      });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (once) {
      await keepOneOff();
      return;
    }
    if (blocked) return;
    const toConfirm = confirmProducts(productDraft, fileParts, products);
    const body: ConfirmBody = {
      profileId: draft.profileId,
      plate:
        draft.plateId === NEW
          ? {
              name: pick.name.trim(),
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
      ...(canManage && !service && toConfirm.length > 0 ? { products: toConfirm } : {}),
      ...(draft.plateId === NEW && service ? { service: true } : {}),
      ...(clearsWish === null || !setsClears ? {} : { clearsItself: clearsWish }),
      ...(detail.slicerPlate === null ? {} : { rememberSlicerPlate: remember }),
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
        [UPLOADS_KEY, PLATES_KEY, PARTS_KEY, PRODUCTS_KEY, FILAMENT_PROFILES_KEY].map((queryKey) =>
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
  const ofProfile = candidates.plates.filter((p) => p.printerProfileId === draft.profileId);
  const known = new Set(fileParts.flatMap((part) => part.partId ?? []));
  const holdsParts = (p: (typeof ofProfile)[number]) =>
    p.current?.objects.some((object) => object.partId !== null && known.has(object.partId)) ===
    true;
  const asOption = (p: (typeof ofProfile)[number]) => ({
    id: p.id,
    name: p.name,
    next: p.nextNumber,
    ...(p.service ? { note: t`service, no parts` } : {}),
  });
  const plateSections: PlateSection[] = [
    {
      id: 'parts',
      title: t`Has parts of this file`,
      plates: ofProfile.filter(holdsParts).map(asOption),
    },
    {
      id: 'others',
      title: t`Other plates of ${profileName}`,
      plates: ofProfile.filter((p) => !holdsParts(p)).map(asOption),
    },
    { id: 'fresh', title: '', plates: [{ id: NEW, name: t`A new plate`, next: null }] },
    // Only a waiting file can become one-off.
    ...(detail.state === 'waiting'
      ? [
          {
            id: 'one-off',
            title: '',
            plates: [{ id: ONCE, name: t`Print once`, next: null, note: t`no plate, no parts` }],
          },
        ]
      : []),
  ];
  const plateLabel = once
    ? t`Print once`
    : plate === null
      ? t`A new plate`
      : (() => {
          const name = plate.name;
          return t`${name}: version ${nextNumber}`;
        })();
  const profileHint =
    proposal.mismatch !== null
      ? t`From the file. ${proposal.mismatch.sentThrough} would refuse it.`
      : detail.source === 'slicer'
        ? t`From the slicer address the file came through.`
        : proposal.profileId !== null && proposal.profileId === draft.profileId
          ? t`The only profile whose model and nozzle match the file.`
          : undefined;
  /** What the plate field says under it: what the choice makes, and why it was proposed. */
  const plateHint = (() => {
    if (once) return t`No plate and no parts. The file stays on the farm among one-off files.`;
    if (plate === null) {
      return profileName === '' ? undefined : t`${profileName} has no plate with this name.`;
    }
    const version =
      plate.current === null
        ? t`This file becomes its first version.`
        : plate.id !== proposal.plateId
          ? t`New prints use version ${nextNumber}; queued and running ones keep version ${nextNumber - 1}.`
          : detail.slicerPlate !== null
            ? t`Chosen in the slicer or linked to its plate. New prints use version ${nextNumber}; queued and running ones keep version ${nextNumber - 1}.`
            : t`Matched by the file name. New prints use version ${nextNumber}; queued and running ones keep version ${nextNumber - 1}.`;
    // A service plate maps no part, so a slip of the choice would drop the part map unseen.
    return plate.service
      ? `${t`A service plate, so the file gives no parts.`} ${version}`
      : version;
  })();
  const previous = plate?.current ?? null;
  const creating =
    canManage && !service
      ? confirmProducts(productDraft, fileParts, products).filter(
          ({ product }) => 'name' in product,
        ).length
      : 0;

  return (
    // Inside the dialog every field label takes the size of a group's, below the dialog's title.
    <InGroupContext.Provider value>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <div className="-mt-3 flex flex-col gap-0.5">
          <span className="mono break-all text-muted">{detail.originalName}</span>
          {detail.slicerPlate !== null && (
            <span className="text-muted">
              {(() => {
                const from = slicerPlateLabel(
                  detail.slicerPlate.projectName,
                  detail.slicerPlate.plateKey,
                );
                return t`From ${from}`;
              })()}
            </span>
          )}
        </div>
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
          {analysis.repeats != null && (
            <p className="m-0 w-full text-muted">
              {analysis.repeats.passes === null
                ? t`The file repeats the plate without end. The numbers are for one pass.`
                : t({
                    message: plural(analysis.repeats.passes, {
                      one: 'The file repeats the plate # time. The numbers are for one pass.',
                      other: 'The file repeats the plate # times. The numbers are for one pass.',
                    }),
                  })}
            </p>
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
          {/* A one-off file keeps the profile it came for: there is nothing to choose. */}
          {!once && (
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
          )}
          <PlateCombo
            label={t`Plate`}
            sections={plateSections}
            value={draft.plateId}
            selectedLabel={plateLabel}
            onChange={(plateId) => setDraft((d) => ({ ...d, plateId }))}
            description={plateHint}
          />
        </div>
        {!once && (
          <>
            {draft.plateId === NEW && (
              <div className="flex flex-col gap-1">
                <Checkbox isSelected={serviceWish} onChange={setServiceWish}>
                  <Trans>Service plate, no parts</Trans>
                </Checkbox>
                <p className="m-0 max-w-prose text-meta text-muted">
                  <Trans>
                    For a print that makes no parts, such as a pass that cleans the bed. The plate
                    stays a service plate for good.
                  </Trans>
                </p>
              </div>
            )}
            {analysis.repeats != null && (
              <ClearsItselfTick
                isSelected={clearsItself}
                isDisabled={!setsClears}
                onChange={setClearsWish}
              />
            )}
            {detail.slicerPlate !== null && (
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <Checkbox isSelected={remember} onChange={setRemember}>
                    <Trans>Remember for this slicer plate</Trans>
                  </Checkbox>
                  {detail.slicerLink !== null && (
                    <Button
                      variant="quiet"
                      onPress={() => {
                        if (detail.slicerLink !== null) void removeLink(detail.slicerLink.id);
                      }}
                    >
                      <Trans>Remove the link</Trans>
                    </Button>
                  )}
                </div>
                <p className="m-0 text-meta text-muted">
                  {detail.slicerLink !== null
                    ? (() => {
                        const linked = detail.slicerLink.plateName;
                        return t`Linked to ${linked}. The next send of this slicer plate goes to the plate you link the file to when the box is ticked.`;
                      })()
                    : t`The next send of this slicer plate goes to the plate you link the file to.`}
                </p>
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

            {!service && (
              <section className="flex flex-col gap-2">
                <Heading>
                  <Trans>Which part is each object</Trans>
                </Heading>
                {askable && <AskPartAi hints={hints} connection={detail.partSuggestionsBy ?? ''} />}
                <div className="flex flex-col gap-4 desk:flex-row desk:items-start desk:gap-6">
                  {onTheBed && groups.length > 0 && (
                    <div className="flex w-full max-w-72 flex-col gap-3 self-center desk:self-start desk:shrink-0">
                      <BedPicture
                        bed={null}
                        objects={analysis.objects.map((object, index) => ({
                          id: object.name,
                          number: index + 1,
                          polygon: object.outline as Array<[number, number]> | null,
                          center: null,
                          look: 'plain' as const,
                        }))}
                        selected={picked}
                        onPick={togglePicked}
                      />
                      <div className="flex flex-wrap gap-1">
                        {analysis.objects.map((object, index) => (
                          <ToggleButton
                            key={object.name}
                            aria-label={t`Object ${index + 1}`}
                            isSelected={picked.has(object.name)}
                            onChange={() => togglePicked(object.name)}
                            className="mono flex size-11 cursor-pointer items-center justify-center rounded-control border border-control-edge text-meta text-text outline-none hover:bg-surface-hover data-[focus-visible]:outline-2 data-[focus-visible]:outline-brass-hi data-[focus-visible]:outline-offset-2 data-[selected]:border-brass-hi data-[selected]:bg-brass-tint"
                          >
                            {index + 1}
                          </ToggleButton>
                        ))}
                      </div>
                      {pickedNames.length === 0 ? (
                        <p className="m-0 text-meta text-muted">
                          <Trans>
                            Pick objects on the bed to give them a row and a part of their own.
                          </Trans>
                        </p>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button onPress={() => changePicks(addPick(picks, pickedNames))}>
                            <Trans>Give them a row</Trans>
                          </Button>
                          <Button variant="quiet" onPress={() => setPicked(new Set())}>
                            <Trans>Clear the picks</Trans>
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col">
                    {(groups.length === 0
                      ? [
                          {
                            key: '',
                            label: t`The whole plate`,
                            names: [] as string[],
                            numbers: [] as number[],
                            picked: false,
                          } satisfies ObjectRow,
                        ]
                      : groups
                    ).map((group) => {
                      const choice = draft.groups[group.key] ?? {
                        value: NONE,
                        newName: '',
                        count: 1,
                      };
                      const count = group.names.length;
                      const before =
                        previous?.objects.filter((o) =>
                          group.picked
                            ? group.names.includes(o.name)
                            : groupObjects([o])[0]?.key === group.key,
                        ) ?? [];
                      const version = previous?.number ?? 0;
                      const hint = choice.value.startsWith(AS)
                        ? /^\d+$/.test(group.key)
                          ? t`As the row above: the object’s name is only a number.`
                          : t`The new part of another row.`
                        : choice.value === NEW
                          ? t`Made when you link the file.`
                          : previous !== null && before.length > 0 && before.length !== count
                            ? t`Version ${version} had ${before.length} of them. This file has ${count}.`
                            : previous !== null &&
                                before.length > 0 &&
                                before[0]?.partId === (choice.value === NONE ? null : choice.value)
                              ? t`As in version ${version}.`
                              : undefined;
                      const fresh = Object.entries(draft.groups).flatMap(([key, other]) =>
                        key === group.key || other.value !== NEW || other.newName.trim() === ''
                          ? []
                          : [
                              {
                                id: `${AS}${key}`,
                                label: other.newName.trim(),
                                section: t`New parts of this file`,
                              },
                            ],
                      );
                      const aiHint = askable ? hints.hintFor(group.names) : null;
                      const offered = aiHint === null ? null : hinted(group.key, aiHint);
                      return (
                        <div
                          key={group.key}
                          data-object-row
                          className="grid gap-2 border-rule border-b py-2 desk:grid-cols-[1fr_auto_1.6fr] desk:items-start"
                        >
                          <div className="flex flex-col pt-2">
                            <span className="mono break-all">{group.label}</span>
                            {count > 1 && !group.picked && (
                              <span className="text-meta text-muted">{t`${count} objects with the same name`}</span>
                            )}
                            {onTheBed && group.numbers.length > 0 && (
                              <span className="text-meta text-muted">
                                {group.picked
                                  ? t`Picked on the bed: ${numbersText(group.numbers)}`
                                  : t`On the bed: ${numbersText(group.numbers)}`}
                              </span>
                            )}
                            {group.picked && (
                              <Button
                                variant="quiet"
                                className="self-start"
                                onPress={() => changePicks(removePick(picks, group.key))}
                              >
                                <Trans>Put back</Trans>
                              </Button>
                            )}
                          </div>
                          <ArrowRight
                            size={16}
                            aria-hidden="true"
                            className="mt-3.5 hidden text-muted desk:block"
                          />
                          <div className="flex min-w-0 flex-col gap-2">
                            <PartSelect
                              layout="stacked"
                              label={t`Part for ${group.label}`}
                              labelHidden
                              first={[
                                { id: NEW, label: t`New part…` },
                                { id: NONE, label: t`Not a part` },
                                ...fresh,
                              ]}
                              parts={candidates.parts.map(({ id, name }) => ({
                                id,
                                name: groups.length === 0 ? name : `${name} ×${count}`,
                              }))}
                              products={allProducts}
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
                            {aiHint !== null && offered !== null && (
                              <PartHintLine
                                hint={aiHint}
                                partName={
                                  candidates.parts.find((part) => part.id === aiHint.partId)?.name
                                }
                                object={group.label}
                                taken={
                                  offered.value === choice.value &&
                                  (offered.newName ?? choice.newName) === choice.newName
                                }
                                onUse={() => setGroup(group.key, offered)}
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
                  </div>
                </div>
              </section>
            )}

            {!service && (draft.plateId === NEW || newParts) && allProducts !== undefined && (
              <section className="flex flex-col gap-2">
                <Heading>
                  <Trans>Products</Trans>
                </Heading>
                <ProductCards
                  parts={fileParts}
                  products={products}
                  draft={productDraft}
                  canManage={canManage}
                  onChange={setProducts}
                />
              </section>
            )}

            {draft.plateId === NEW && (
              <>
                <PlateNameChoice
                  pick={pick}
                  label={t`Name of the plate`}
                  warning={
                    taken !== undefined && (
                      <div className="flex flex-wrap items-center gap-3">
                        <Alert tone="warning">{t`${profileName} has a plate with this name.`}</Alert>
                        <Button
                          variant="plain"
                          onPress={() => setDraft((d) => ({ ...d, plateId: taken.id }))}
                        >
                          {(() => {
                            const next = taken.nextNumber;
                            return t`Make it version ${next} of that plate`;
                          })()}
                        </Button>
                      </div>
                    )
                  }
                />
                <TextField
                  label={t`Tags a printer must have`}
                  description={t`Separate tags with commas.`}
                  value={draft.tags}
                  onChange={(tags) => setDraft((d) => ({ ...d, tags }))}
                />
              </>
            )}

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
                    <ArrowRight
                      size={16}
                      aria-hidden="true"
                      className="hidden text-muted desk:block"
                    />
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

            <section className="flex flex-col gap-2">
              <UploadProjectField
                uploadId={detail.id}
                attached={detail.hasProject}
                onChange={() =>
                  queryClient.invalidateQueries({ queryKey: [...UPLOADS_KEY, 'one', detail.id] })
                }
              />
            </section>
          </>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        {fromPrinter && !once && (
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
            {once ? (
              <Button type="submit" variant="brass" isPending={pending}>
                {canStart ? t`Print once…` : t`Keep as a one-off file`}
              </Button>
            ) : spreadChoice ? (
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
                  : draft.plateId !== NEW
                    ? t`Create version ${nextNumber}`
                    : creating > 1
                      ? t({
                          message: plural(creating, {
                            one: 'Create # product and the plate',
                            other: 'Create # products and the plate',
                          }),
                        })
                      : creating === 1
                        ? t`Create the product and the plate`
                        : t`Create the plate`}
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
