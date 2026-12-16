import type { Settings } from './settings.ts';

/** What the first line of a spool label names (spool label design): the filament, or the farm's colour name. */
export const SPOOL_TITLES = ['filament', 'colourName'] as const;
export type SpoolTitle = (typeof SPOOL_TITLES)[number];

/** What a spool label is made from: a loaded spool or one in the farm's Spoolman. */
export interface SpoolLabelFacts {
  source: 'spoolman' | 'manual';
  /** The Spoolman spool id; null for a filament entered by hand. */
  id: string | null;
  material: string;
  /** For a hand-entered filament, the words a person typed for its colour. */
  colour: string;
  filamentName?: string | null;
  vendor?: string | null;
  comment?: string | null;
  /** The farm's name for the filament's colour; null when it has none. */
  colourName: string | null;
}

export type SpoolLabelSettings = Pick<
  Settings,
  'spoolTitle' | 'spoolShowVendor' | 'spoolShowNumber' | 'spoolShowComment'
>;

/**
 * A spool label's parts, free of any language: the first line, and the fields of the second that the
 * farm shows. A field is null when it is switched off or has no value; `number` is the bare id.
 */
export interface SpoolLabelParts {
  title: string;
  /** A filament entered by hand, which has no Spoolman fields. */
  manual: boolean;
  vendor: string | null;
  number: string | null;
  comment: string | null;
}

function filled(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

function withColour(material: string, colour: string | null): string {
  return colour === null ? material : `${material}, ${colour}`;
}

/** The filament's name with the material after it, unless the name already says it. */
function filamentTitle(name: string, material: string): string {
  if (material === '' || name.toLowerCase().includes(material.toLowerCase())) return name;
  return `${name} ${material}`;
}

/** What a spool label says under the farm's settings (spool label design, "What a label holds"). */
export function spoolLabelParts(
  facts: SpoolLabelFacts,
  settings: SpoolLabelSettings,
): SpoolLabelParts {
  const material = facts.material.trim();
  if (facts.source === 'manual') {
    return {
      title: withColour(material, filled(facts.colour)),
      manual: true,
      vendor: null,
      number: null,
      comment: null,
    };
  }
  const name = filled(facts.filamentName);
  const colourName = filled(facts.colourName);
  const title =
    settings.spoolTitle === 'colourName' && colourName !== null
      ? withColour(material, colourName)
      : name !== null
        ? filamentTitle(name, material)
        : withColour(material, colourName);
  return {
    title,
    manual: false,
    vendor: settings.spoolShowVendor === 'on' ? filled(facts.vendor) : null,
    number: settings.spoolShowNumber === 'on' ? filled(facts.id) : null,
    comment: settings.spoolShowComment === 'on' ? filled(facts.comment) : null,
  };
}

/** A label on one line, for a chat message: "Whiskers Red PETG · Meow Filaments · №1378". */
export function spoolDetailText(parts: SpoolLabelParts): string {
  return [
    parts.title,
    parts.vendor,
    parts.number === null ? null : `№${parts.number}`,
    parts.comment,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** A filament to bring: the label's first line and the maker, never the number or the comment. */
export function filamentWords(facts: SpoolLabelFacts, settings: SpoolLabelSettings): string {
  const parts = spoolLabelParts(facts, settings);
  return parts.vendor === null ? parts.title : `${parts.title} · ${parts.vendor}`;
}
