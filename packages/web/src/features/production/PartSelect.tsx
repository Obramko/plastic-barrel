import { useLingui } from '@lingui/react/macro';
import { Select, type SelectOption, type SelectProps } from '../../ui/Select.tsx';

export interface PartSelectProps extends Omit<SelectProps, 'options'> {
  /** The parts to choose from, in the order each section keeps. */
  parts: ReadonlyArray<{ id: string; name: string }>;
  /** The farm's products, a section each. Archived ones are left out; undefined while they load. */
  products:
    | ReadonlyArray<{
        id: string;
        name: string;
        archived: boolean;
        lines: ReadonlyArray<{ partId: string }>;
      }>
    | undefined;
  /** Choices that are not parts of the farm, on top of the list. */
  first?: SelectOption[];
}

/**
 * One part of many, listed under its product, since parts of several products share names such as
 * "Lid". A part of several products stands under each of them and is one value all the same; the
 * field names the products beside the part.
 */
export function PartSelect({
  parts,
  products = [],
  first = [],
  onChange,
  ...select
}: PartSelectProps) {
  const { t } = useLingui();
  // A list needs a key per row. The first row of a part has its id, which the field's value finds.
  const partOf = new Map<string, string>();
  const homes = products
    .filter((product) => !product.archived)
    .map((product) => ({ ...product, partIds: new Set(product.lines.map((line) => line.partId)) }));
  const option = (part: { id: string; name: string }, home?: (typeof homes)[number]) => {
    const all = homes.filter((product) => product.partIds.has(part.id));
    const id = home === undefined || home === all[0] ? part.id : `${home.id}:${part.id}`;
    partOf.set(id, part.id);
    const names = all.map((product) => product.name).join(', ');
    const others = all
      .filter((product) => product !== home)
      .map((product) => product.name)
      .join(', ');
    return {
      id,
      label: part.name,
      ...(names === '' ? {} : { fieldText: `${part.name} · ${names}` }),
      ...(others === '' ? {} : { line: t`Also in ${others}` }),
    };
  };
  const inProducts = homes.flatMap((home) =>
    parts
      .filter((part) => home.partIds.has(part.id))
      .map((part) => ({ ...option(part, home), section: home.name })),
  );
  const loose = parts
    .filter((part) => !homes.some((home) => home.partIds.has(part.id)))
    .map((part) => ({
      ...option(part),
      // With no product above it, the heading would only say what the whole list is.
      ...(inProducts.length === 0 ? {} : { section: t`No product` }),
    }));
  return (
    <Select
      {...select}
      options={[...first, ...inProducts, ...loose]}
      onChange={(id) => onChange(partOf.get(id) ?? id)}
    />
  );
}
