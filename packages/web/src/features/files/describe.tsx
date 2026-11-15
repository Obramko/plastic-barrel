import { Add, Help, PlayOutline, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { objectBaseName } from '@plastic-barrel/core';
import type { ReactNode } from 'react';
import { useDates } from '../../app/dates.ts';
import type { Upload } from './queries.ts';

/** Objects that share a name but for their number, such as `handle_1` to `handle_5`. */
export interface ObjectGroup {
  key: string;
  /** "handle_1 … handle_5", or the one name. */
  label: string;
  names: string[];
}

/** The file's objects grouped by their name without the number, in file order (screens README 2). */
export function groupObjects(objects: ReadonlyArray<{ name: string }>): ObjectGroup[] {
  const groups = new Map<string, string[]>();
  for (const { name } of objects) {
    const key = objectBaseName(name).toLowerCase() || name;
    groups.set(key, [...(groups.get(key) ?? []), name]);
  }
  return [...groups].map(([key, names]) => ({
    key,
    names,
    label: names.length === 1 ? (names[0] ?? key) : `${names[0]} … ${names.at(-1)}`,
  }));
}

/** "2 h 14 min", "45 min". */
export function useDuration(): (seconds: number) => string {
  const { t } = useLingui();
  return (seconds) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.round((seconds % 3600) / 60);
    return hours === 0 ? t`${minutes} min` : t`${hours} h ${minutes} min`;
  };
}

/** Where an upload came from and when: "From the slicer, through the Cat Tower 0.4 address, 26 Oct 03:50". */
export function useOrigin(): (
  upload: Upload,
  profileName: (id: string | null) => string | null,
) => string {
  const { t } = useLingui();
  const dates = useDates();
  return (upload, profileName) => {
    const when = dates.format(new Date(upload.createdAt), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const who = upload.sentByName ?? '';
    if (upload.source === 'slicer') {
      const profile = profileName(
        upload.proposal.mismatch === null ? upload.proposal.profileId : null,
      );
      const through = upload.proposal.mismatch?.sentThrough ?? profile;
      if (through === null) {
        return who === '' ? t`From the slicer, ${when}` : t`From the slicer, by ${who}, ${when}`;
      }
      return who === ''
        ? t`From the slicer, through the ${through} address, ${when}`
        : t`From the slicer, through the ${through} address, by ${who}, ${when}`;
    }
    if (upload.source === 'printer')
      return who === '' ? t`Imported from a printer, ${when}` : t`Imported by ${who}, ${when}`;
    if (upload.source === 'api')
      return who === ''
        ? t`Sent through the API, ${when}`
        : t`Sent through the API by ${who}, ${when}`;
    return who === '' ? t`Uploaded ${when}` : t`Uploaded by ${who}, ${when}`;
  };
}

/** What the manager makes of a waiting upload, in one sentence. */
export function useSummary(): (upload: Upload, plateName: string | null) => string {
  const { t } = useLingui();
  return (upload, plateName) => {
    const { mismatch } = upload.proposal;
    if (mismatch !== null) {
      const { slicedFor, sentThrough, takenFrom } = mismatch;
      return takenFrom === undefined
        ? t`Sliced for ${slicedFor}, sent through ${sentThrough}.`
        : t`Sliced for ${slicedFor}, taken from ${takenFrom} (${sentThrough}).`;
    }
    if (upload.reasons.includes('unknown_slicer'))
      return t`The file does not say which slicer made it.`;
    if (plateName === null) return t`No plate with this name yet.`;
    if (upload.reasons.includes('changed_objects'))
      return t`Next version of “${plateName}”: the objects changed.`;
    if (upload.reasons.includes('changed_slots'))
      return t`Next version of “${plateName}”: the filament slots changed.`;
    return t`Next version of “${plateName}”.`;
  };
}

const TONE = {
  check: 'border-check/40 text-check',
  err: 'border-err/50 text-err',
  brass: 'border-brass/40 bg-brass-tint text-brass-hi',
  busy: 'border-busy/40 text-busy',
} as const;

function ReasonChip({
  tone,
  icon,
  children,
}: {
  tone: keyof typeof TONE;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex min-h-6 items-center gap-1.5 rounded-full border px-2.5 text-meta ${TONE[tone]}`}
    >
      {icon}
      {children}
    </span>
  );
}

/** The reasons an upload waits, and whether the slicer asked to print it, as chips. */
export function ReasonChips({ upload }: { upload: Upload }) {
  const { t } = useLingui();
  const icon = (Icon: typeof WarningAlt) => <Icon size={14} aria-hidden="true" />;
  // A file sliced for another profile says so first: it is the reason that changes the most.
  const reasons = [...upload.reasons].sort(
    (a, b) => Number(b === 'profile_mismatch') - Number(a === 'profile_mismatch'),
  );
  const chips: ReactNode[] = reasons.map((reason) => {
    switch (reason) {
      case 'profile_mismatch':
        return (
          <ReasonChip key={reason} tone="err" icon={icon(WarningAlt)}>
            {t`other printer profile`}
          </ReasonChip>
        );
      case 'new_plate':
        return (
          <ReasonChip key={reason} tone="brass" icon={icon(Add)}>
            {upload.slicerPlate?.newPlateName == null
              ? t`new plate`
              : (() => {
                  const name = upload.slicerPlate.newPlateName;
                  return t`new plate: ${name}`;
                })()}
          </ReasonChip>
        );
      case 'changed_objects':
        return (
          <ReasonChip key={reason} tone="check" icon={icon(WarningAlt)}>
            {t`objects changed`}
          </ReasonChip>
        );
      case 'changed_slots':
        return (
          <ReasonChip key={reason} tone="check" icon={icon(WarningAlt)}>
            {t`slots changed`}
          </ReasonChip>
        );
      case 'unknown_slicer':
        return (
          <ReasonChip key={reason} tone="check" icon={icon(Help)}>
            {t`unknown slicer`}
          </ReasonChip>
        );
    }
    return null;
  });
  if (upload.printRequested) {
    chips.push(
      <ReasonChip key="print" tone="busy" icon={icon(PlayOutline)}>
        {t`sent with “Upload and print”`}
      </ReasonChip>,
    );
  }
  return chips.length === 0 ? null : <span className="flex flex-wrap gap-1.5">{chips}</span>;
}
