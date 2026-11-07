import { useLingui } from '@lingui/react/macro';

/** An extra bed zone, by the name its `heater_generic` section gives it. */
const BED_ZONE = /^heater_generic heater_bed_?(.+)$/;

/** A heater in a person's words; the zones of one bed each get a name of their own. */
export function useHeaterName(): (heater: { id: string; kind: string }) => string {
  const { t } = useLingui();
  return ({ id, kind }) => {
    if (kind === 'extruder') return t`Nozzle`;
    if (kind !== 'bed') return id;
    const zone = BED_ZONE.exec(id)?.[1]?.replaceAll('_', ' ');
    return zone === undefined ? t`Bed` : t`Bed ${zone} zone`;
  };
}
