import { ChevronRight } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { PrinterView } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { buttonClass } from '../../ui/Button.tsx';
import type { AwaitingStart } from './ConfirmStartGroup.tsx';
import { unlinkedProfilesOf } from './decisionText.tsx';
import { useSchedulerNext } from './queries.ts';

/** A filament profile without links and the printers whose next plate needs it. */
export interface MissingLinks {
  profile: { id: string; name: string };
  printers: PrinterView[];
}

/**
 * The filament profiles whose missing links will stop the next start of a printer, for a person who
 * may link filaments: linked in time, nothing waits. A start that waits already has its own row,
 * whose dialog links them, so its profile is left out.
 */
export function useMissingLinks(
  printers: PrinterView[],
  awaiting: AwaitingStart[],
): MissingLinks[] {
  const me = useMe().data;
  const next = useSchedulerNext().data;
  if (me == null || !can(me, 'filaments.map')) return [];
  const asked = new Set(
    awaiting.flatMap(({ start }) => unlinkedProfilesOf(start).map(({ id }) => id)),
  );
  const missing = new Map<string, MissingLinks>();
  for (const printer of printers) {
    const start = next?.find((decision) => decision.printerId === printer.id)?.start;
    if (start == null) continue;
    for (const profile of unlinkedProfilesOf(start)) {
      if (asked.has(profile.id)) continue;
      const entry = missing.get(profile.id) ?? { profile, printers: [] };
      entry.printers.push(printer);
      missing.set(profile.id, entry);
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

/** One row of "Link filaments": the profile, which printers it will stop, and the way to its links. */
export function MissingLinksRow({ item }: { item: MissingLinks }) {
  const { t, i18n } = useLingui();
  const { name: linkingName } = item.profile;
  const printers = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    item.printers.map((printer) => printer.name),
  );
  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 desk:min-h-14 desk:flex-row desk:items-center desk:gap-4 desk:py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold text-label">{linkingName}</span>
        <span className="text-muted">
          {t`The farm does not know which filaments suit this profile. The next plate on ${printers} will wait for a person.`}
        </span>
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
