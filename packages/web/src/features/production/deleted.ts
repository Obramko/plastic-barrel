import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { allNamedColoursQuery, type NamedColour } from './queries.ts';

/** "Orange (deleted)": the name of a colour or an effect that only old rules still name. */
export function useDeletedText(): (name: string, deleted: boolean | undefined) => string {
  const { t } = useLingui();
  return (name, deleted) => (deleted === true ? t`${name} (deleted)` : name);
}

/**
 * The named colours as rules and lists show them, deleted ones among them and named as such.
 * Undefined while they load. What offers colours takes `namedColoursQuery`.
 */
export function useShownColours(enabled = true): NamedColour[] | undefined {
  const api = useApi();
  const deletedText = useDeletedText();
  const { data } = useQuery({ ...allNamedColoursQuery(api), enabled });
  return data?.map((colour) =>
    colour.deleted ? { ...colour, name: deletedText(colour.name, true) } : colour,
  );
}
