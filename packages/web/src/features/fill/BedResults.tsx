import { CheckmarkOutline, InProgress, PauseOutline, Time, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  bedsOf,
  leftOut,
  MOST,
  type SearchView,
  type SourcePart,
  type Wanted,
} from '@plastic-barrel/fill';
import type { CSSProperties } from 'react';
import { Button } from '../../ui/Button.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { BedDrawing } from './BedDrawing.tsx';
import { type Group, partName } from './plan.ts';

/** How far the search for one project on one printer is, with what a person can do about it. */
export function SearchState({
  group,
  parts,
  wanted,
  view,
  isBare,
  onEnough,
  onMore,
}: {
  group: Group;
  parts: readonly SourcePart[];
  wanted: Wanted;
  view: SearchView;
  /** The project gets no settings. */
  isBare: boolean;
  onEnough: () => void;
  onMore: () => void;
}) {
  const { state, found } = view;
  const out = leftOut(found, wanted);
  const canGoOn =
    state === 'failed' ||
    ((state === 'ended' || state === 'stopped') &&
      (wanted.most || out.tooMany.length + out.unfinished.length > 0));
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-1">
      <State group={group} parts={parts} view={view} wanted={wanted} isBare={isBare} />
      {state === 'searching' && found.most > 0 && (
        <Button variant="quiet" onPress={onEnough}>
          <Trans context="ends a search">Enough</Trans>
        </Button>
      )}
      {canGoOn && (
        <Button variant="quiet" onPress={onMore}>
          <Trans>Search more</Trans>
        </Button>
      )}
    </div>
  );
}

/** The beds found for one project on one printer, drawn to one scale across the page. */
export function Beds({
  group,
  parts,
  wanted,
  view: { found, bed, state },
  widest,
}: {
  group: Group;
  parts: readonly SourcePart[];
  wanted: Wanted;
  view: SearchView;
  /** The width of the widest bed on the page. */
  widest: number;
}) {
  const { t, i18n } = useLingui();
  const counts = bedsOf(found, wanted);
  if (bed === null || counts.length === 0) return null;
  const { tooMany, unfinished } = leftOut(found, wanted);
  const listed = (out: number[]) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      out.map((count) => `×${i18n.number(count)}`),
    );
  const outList = listed(tooMany);
  const unfinishedList = listed(unfinished);
  const outlines = group.items.map(({ part }) => parts[part]?.outline ?? []);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ul className="m-0 flex list-none flex-wrap items-end gap-x-4 gap-y-3 p-0">
        {counts.map((count) => {
          const number = i18n.number(count);
          return (
            <li
              key={count}
              style={{ '--share': bed.bed.width / widest } as CSSProperties}
              className="flex w-[calc(var(--share)*9.5rem)] flex-col gap-1.5 desk:w-[calc(var(--share)*9.25rem)]"
            >
              <BedDrawing
                bed={bed.bed}
                outlines={outlines}
                placements={found.beds.get(count) ?? []}
              />
              <span>
                <span className="mono">×{number}</span>{' '}
                {wanted.most && count === found.most && (
                  <span className="text-meta text-muted">
                    <Trans context="the bed with the largest count">the most</Trans>
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {state !== 'searching' && tooMany.length > 0 && (
        <p className="m-0 text-meta text-muted">
          {t({
            message: plural(tooMany.length, {
              one: `${outList} does not fit, so the project gets no such bed.`,
              other: `${outList} do not fit, so the project gets no such beds.`,
            }),
          })}
        </p>
      )}
      {state !== 'searching' && unfinished.length > 0 && (
        <p className="m-0 text-meta text-muted">
          <Trans>
            No bed was found for {unfinishedList} before the search was stopped. “Search more” goes
            on looking.
          </Trans>
        </p>
      )}
    </div>
  );
}

function State({
  group,
  parts,
  view: { state, found, refusal },
  wanted,
  isBare,
}: {
  group: Group;
  parts: readonly SourcePart[];
  view: SearchView;
  wanted: Wanted;
  isBare: boolean;
}) {
  const { t, i18n } = useLingui();
  const sets = group.items.length > 1 || (group.items[0]?.count ?? 1) > 1;
  const most = i18n.number(found.most);
  const next = i18n.number(found.most + 1);
  const check = (label: string) => (
    <StatusMark icon={WarningAlt} tone="text-check" label={label} truncate={false} />
  );
  switch (state) {
    case 'waiting':
      return <StatusMark icon={Time} tone="text-muted" label={t`Waits for another search`} />;
    case 'searching': {
      const label =
        found.most === 0
          ? t`Looking for room`
          : sets
            ? t({
                message: plural(found.most, {
                  one: `${most} set fits, trying ${next}`,
                  other: `${most} sets fit, trying ${next}`,
                }),
              })
            : t({
                message: plural(found.most, {
                  one: `${most} fits, trying ${next}`,
                  other: `${most} fit, trying ${next}`,
                }),
              });
      return (
        <span role="status">
          <StatusMark icon={InProgress} tone="text-busy" label={label} truncate={false} />
        </span>
      );
    }
    case 'failed':
      return check(t`The search broke off`);
    case 'refused': {
      const item = refusal?.part == null ? undefined : group.items[refusal.part];
      const part = partName(parts[item?.part ?? 0]?.name ?? '');
      switch (refusal?.reason) {
        case 'too_tall':
          return check(t`The part “${part}” is taller than this printer prints`);
        case 'too_large':
          return check(t`The part “${part}” is larger than this bed`);
        case 'filaments':
          return check(
            t`This file has fewer filaments than the parts use. Choose another file or printer.`,
          );
        case 'prime_tower':
          return check(
            isBare
              ? t`Several filaments may need a prime tower, and without settings its place is not known.`
              : t`These settings print a prime tower, and its place is known only after slicing.`,
          );
        case 'spiral':
          return check(t`A spiral vase prints one part at a time.`);
        default:
          return check(t`The part “${part}” has no area on the bed`);
      }
    }
    case 'ended':
    case 'stopped': {
      if (!wanted.most && wanted.counts.length === 0) return null;
      if (found.most === 0 && found.tried === 0) {
        return (
          <StatusMark
            icon={PauseOutline}
            tone="text-muted"
            label={t`Stopped before a bed was found`}
            truncate={false}
          />
        );
      }
      if (found.most === 0) {
        return check(sets ? t`One set does not fit this bed` : t`Nothing fits this bed`);
      }
      if (!wanted.most) {
        return (
          <StatusMark icon={CheckmarkOutline} tone="text-done" label={t`The beds are ready`} />
        );
      }
      // Also after a smaller count was added to a search that a person had stopped.
      if (state === 'stopped' || found.tried < MOST) {
        const label = sets
          ? t({
              message: plural(found.most, { one: `${most} set fits`, other: `${most} sets fit` }),
            })
          : t({ message: plural(found.most, { one: `${most} fits`, other: `${most} fit` }) });
        return <StatusMark icon={PauseOutline} tone="text-muted" label={label} truncate={false} />;
      }
      const label = sets
        ? t({
            message: plural(found.most, {
              one: `At most ${most} set fits`,
              other: `At most ${most} sets fit`,
            }),
          })
        : t({
            message: plural(found.most, {
              one: `At most ${most} fits`,
              other: `At most ${most} fit`,
            }),
          });
      return <StatusMark icon={CheckmarkOutline} tone="text-done" label={label} truncate={false} />;
    }
  }
}
