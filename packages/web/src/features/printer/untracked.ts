import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import type { FilamentProfile, NamedColour } from '../production/queries.ts';

/** One line of what may be loaded on a printer without tracking: a profile and its colours. */
export type UntrackedEntry = NonNullable<PrinterView['untrackedLast']>[number];

/**
 * A printer as one of its tools sees it (untracked filament per head design 2.1), for the panel and
 * the dialogs that speak of a printer's filament: named "Tiger T0", with the tool's own spool, list
 * and empty mark, and "Spool replaced?" only when it asks about this tool. A printer that keeps no
 * spool per tool stays as it is.
 */
export function printerOnTool(printer: PrinterView, tool: number | null): PrinterView {
  const held = tool === null ? undefined : printer.tools?.find((one) => one.tool === tool);
  if (held === undefined) return printer;
  const { spool, untracked, untrackedLast, empty } = held;
  const question = printer.spoolQuestion ?? null;
  return {
    ...printer,
    name: `${printer.name} T${held.tool}`,
    spool,
    untracked,
    untrackedLast,
    empty,
    // What it answers speaks of one tool, so asking again changes nothing.
    tools: [],
    spoolQuestion:
      question !== null && (question.tool ?? held.tool) === held.tool ? question : null,
  };
}

/**
 * The filament profiles a printer's list offers (untracked filament design 7.4): those of the
 * printer's own printer profile, or every one for a printer without a profile.
 */
export function profilesFor(
  printer: Pick<PrinterView, 'profileId'>,
  profiles: readonly FilamentProfile[],
): FilamentProfile[] {
  return printer.profileId === null
    ? [...profiles]
    : profiles.filter((profile) => profile.printerProfileId === printer.profileId);
}

/** The named colours of the filaments linked to a profile, the checkboxes under it (7.5). */
export function coloursOf(
  profile: Pick<FilamentProfile, 'filamentIds'> | undefined,
  named: readonly NamedColour[],
): NamedColour[] {
  const linked = new Set(profile?.filamentIds ?? []);
  return named.filter((colour) => colour.filamentIds.some((id) => linked.has(id)));
}

/**
 * The list the dialog opens with (7.6): the printer's last one, else one entry built from the spool
 * being unlinked, the first profile linked to its filament ticked with its named colour, else none.
 * A colour deleted since the last list is left out, for the server takes no list that names one.
 */
export function firstList(
  printer: Pick<PrinterView, 'profileId' | 'spool' | 'untrackedLast' | 'untracked'>,
  profiles: readonly FilamentProfile[],
  named: readonly NamedColour[],
): UntrackedEntry[] {
  const current = printer.untracked?.entries ?? printer.untrackedLast ?? null;
  if (current !== null && current.length > 0) {
    const known = new Set(named.map((colour) => colour.id));
    return current.map((entry) => ({
      ...entry,
      namedColourIds: entry.namedColourIds.filter((id) => known.has(id)),
    }));
  }
  const filamentId = printer.spool?.filamentId ?? null;
  if (filamentId === null) return [];
  const profile = profilesFor(printer, profiles).find((candidate) =>
    candidate.filamentIds.includes(filamentId),
  );
  if (profile === undefined) return [];
  const colour = named.find((candidate) => candidate.filamentIds.includes(filamentId));
  return [
    { filamentProfileId: profile.id, namedColourIds: colour === undefined ? [] : [colour.id] },
  ];
}

/** A list line as the panel and the start dialog show it: the profile, then its colours or none. */
export interface ListLine {
  profile: string;
  colours: Array<{ id: string; name: string; hex: string | null }>;
}

export function listLines(
  entries: readonly UntrackedEntry[],
  profiles: readonly FilamentProfile[],
  named: readonly NamedColour[],
): ListLine[] {
  return entries.map((entry) => ({
    profile: profiles.find((profile) => profile.id === entry.filamentProfileId)?.name ?? '',
    colours: entry.namedColourIds.flatMap((id) => named.filter((colour) => colour.id === id)),
  }));
}

/** "Cat PLA Basic: white, cream; Tabby PETG: any colour", for a line of text. */
export function useListText(): (lines: readonly ListLine[]) => string {
  const { t } = useLingui();
  return (lines) =>
    lines
      .map((line) =>
        line.colours.length === 0
          ? t`${line.profile}: any colour`
          : `${line.profile}: ${line.colours.map((colour) => colour.name).join(', ')}`,
      )
      .join('; ');
}

/** "10 Dec, 14:20", for since when a printer is empty or without tracking. */
export function useSinceText(): (at: string | Date) => string {
  const dates = useDates();
  return (at) =>
    dates.format(new Date(at), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
}
