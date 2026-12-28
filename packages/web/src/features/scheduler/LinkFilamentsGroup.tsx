import { ChevronRight } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { buttonClass } from '../../ui/Button.tsx';
import type { AwaitingStart } from './ConfirmStartGroup.tsx';
import { useWaitingPlates, type WaitingPlate } from './queries.ts';

type WaitingProfile = WaitingPlate['profiles'][number];

/** A filament profile whose missing links keep plates in the queues waiting, the most urgent first. */
export interface MissingLinks {
  profile: WaitingProfile;
  plates: WaitingPlate[];
}

/**
 * The filament profiles that keep plates waiting while the printers print the rest, for a person who
 * may link filaments. A start that waits on a printer already has its own row, whose dialog links
 * them, so its profiles are left out.
 */
export function useMissingLinks(awaiting: AwaitingStart[]): MissingLinks[] {
  const me = useMe().data;
  const mayLink = me != null && can(me, 'filaments.map');
  const plates = useWaitingPlates(mayLink).data ?? [];
  if (!mayLink) return [];
  const asked = new Set(
    awaiting.flatMap(({ start }) =>
      [...start.unmappedSlots, ...(start.notLinkedSlots ?? [])].map(
        (slot) => slot.filamentProfileId,
      ),
    ),
  );
  const missing = new Map<string, MissingLinks>();
  for (const plate of plates) {
    for (const profile of plate.profiles) {
      if (asked.has(profile.id)) continue;
      const known = missing.get(profile.id);
      const loaded = [...new Set([...(known?.profile.loaded ?? []), ...profile.loaded])];
      missing.set(profile.id, {
        profile: { ...profile, loaded },
        plates: [...(known?.plates ?? []), plate],
      });
    }
  }
  return [...missing.values()];
}

/** The way to the filament profiles, where links are made; nothing for a person who may not make them. */
export function LinkFilamentsLink() {
  const { t } = useLingui();
  const me = useMe().data;
  if (me == null || !can(me, 'filaments.map')) return null;
  return (
    <Link
      to="/filaments"
      search={{ section: 'profiles' }}
      className="inline-flex min-h-11 items-center text-brass-hi"
    >
      {t({ message: 'Link filaments', context: 'an action' })}
    </Link>
  );
}

/**
 * One row of "Link filaments": the profile, the plates that wait for it and why, the order that needs
 * one of them by a date, and the way to the profile's links.
 */
export function MissingLinksRow({ item }: { item: MissingLinks }) {
  const { t, i18n } = useLingui();
  const dates = useDates();
  const { profile } = item;
  const linkingName = profile.name;
  const list = (names: Iterable<string>) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(new Set(names));
  const plates = list(item.plates.map(({ plate }) => plate.name));
  const loaded = list(profile.loaded.flatMap((name) => name ?? []));
  const order = item.plates.find((plate) => plate.order?.deadline != null)?.order;
  const orderName = order?.name;
  const due =
    order?.deadline == null
      ? null
      : dates.format(new Date(order.deadline), { day: 'numeric', month: 'long' });
  const why =
    profile.why === 'filament_unmapped'
      ? t`The farm does not know which filaments suit this profile.`
      : loaded === ''
        ? t`The loaded filament is not linked to this profile.`
        : t`This profile is not linked to what is loaded: ${loaded}.`;
  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 desk:min-h-14 desk:flex-row desk:items-center desk:gap-4 desk:py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="break-words font-semibold text-label">{linkingName}</span>
        <span className="text-muted">
          {why} {t`Waiting in the queue: ${plates}.`}
        </span>
        {due !== null && (
          <span className="text-check">{t`The order ${orderName} needs it by ${due}.`}</span>
        )}
      </div>
      <Link
        to="/filaments"
        search={{ section: 'profiles' }}
        aria-label={t`Link filaments to ${linkingName}`}
        className={`${buttonClass()} w-full desk:w-auto`}
      >
        {t({ message: 'Link filaments', context: 'an action' })}
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </li>
  );
}
