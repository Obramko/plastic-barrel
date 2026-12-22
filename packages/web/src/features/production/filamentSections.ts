/** The sections of the Filaments page; the first has no `section` in its address. */
export const FILAMENT_SECTIONS = ['colours', 'effects', 'profiles', 'density'] as const;

export type FilamentSection = (typeof FILAMENT_SECTIONS)[number];

export interface FilamentsSearch {
  section?: Exclude<FilamentSection, 'colours'>;
}

/** Keeps `section` only when it names a section other than the first, so a link can open it. */
export function filamentsSearch(search: Record<string, unknown>): FilamentsSearch {
  const section = FILAMENT_SECTIONS.find((one) => one === search.section);
  return section === undefined || section === 'colours' ? {} : { section };
}
