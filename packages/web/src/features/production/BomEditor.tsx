import { Add, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { marginFor, requiredFor } from '@plastic-barrel/core';
import { useId, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { PartThumb, ROW, TH } from './bits.tsx';
import { PartSelect } from './PartSelect.tsx';
import type { BomLine, Part, Product } from './queries.ts';

type MarginKind = 'none' | 'percent' | 'count';

export interface BomEditorProps {
  lines: BomLine[];
  /** Every part, to name the lines and offer the ones a line may take. */
  parts: Part[];
  /** Every product, to list the parts to add under the products they are in. */
  products: Product[];
  onChange: (lines: BomLine[]) => void;
  /** Whether the user may change the product (`catalog.manage`); without it the table only reads. */
  manage: boolean;
}

const NUMBER_FIELD =
  'field mono min-h-11 w-20 px-3 text-text outline-brass-hi data-[focus-visible]:outline-2 focus-visible:outline-2 focus-visible:outline-offset-2';

/** A whole number from a field, or the fallback when the field holds none. */
function whole(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : Math.max(0, parsed);
}

/**
 * The parts in one kit of a product (spec 2.2, decision 16): a part, how many per kit and a margin
 * against rejects per line, none, a percentage of the order or a fixed count of parts. An example
 * order size works the last column out the way an order does: "10 + 1".
 */
export function BomEditor({ lines, parts, products, onChange, manage }: BomEditorProps) {
  const { t } = useLingui();
  const [kits, setKits] = useState(10);
  const [adding, setAdding] = useState('');
  const kitsId = useId();
  const marginOptions: SegmentedOption<MarginKind>[] = [
    { id: 'none', label: t`None` },
    { id: 'percent', label: '%' },
    { id: 'count', label: t`parts` },
  ];
  const nameOf = (partId: string) =>
    parts.find((part) => part.id === partId)?.name ?? t`A removed part`;
  const free = parts.filter(
    (part) => !part.archived && !lines.some((line) => line.partId === part.id),
  );

  function change(index: number, next: BomLine) {
    onChange(lines.map((line, i) => (i === index ? next : line)));
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={kitsId} className="font-medium">
          <Trans>Example order</Trans>
        </label>
        <input
          id={kitsId}
          type="number"
          inputMode="numeric"
          min={1}
          value={kits}
          onChange={(event) => setKits(whole(event.target.value, 0))}
          className={NUMBER_FIELD}
        />
        <span className="text-muted">
          <Trans>kits; the last column follows it</Trans>
        </span>
      </div>
      {lines.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No parts in this product yet.</Trans>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>
                  <Trans>Part</Trans>
                </th>
                <th className={TH}>
                  <Trans>Per kit</Trans>
                </th>
                <th className={TH}>
                  <Trans>Margin</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Prints for the example order</Trans>
                </th>
                {manage && (
                  <th className={TH}>
                    <span className="sr-only">
                      <Trans>Remove line</Trans>
                    </span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => {
                const part = parts.find((candidate) => candidate.id === line.partId);
                const name = nameOf(line.partId);
                const kind: MarginKind = line.margin === null ? 'none' : line.margin.kind;
                const required = requiredFor(kits, line.quantity);
                const extra = marginFor(line.margin, kits, line.quantity);
                return (
                  <tr key={line.partId} className={ROW}>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-3">
                        <PartThumb imageId={part?.imageId ?? null} />
                        <span className="font-medium">{name}</span>
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {manage ? (
                        <input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          aria-label={t`Per kit: ${name}`}
                          value={line.quantity}
                          onChange={(event) =>
                            change(index, { ...line, quantity: whole(event.target.value, 1) })
                          }
                          className={NUMBER_FIELD}
                        />
                      ) : (
                        <span className="mono">{line.quantity}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {manage ? (
                        <span className="flex flex-wrap items-center gap-2">
                          <SegmentedControl
                            label={t`Margin: ${name}`}
                            labelHidden
                            options={marginOptions}
                            value={kind}
                            onChange={(next) =>
                              change(index, {
                                ...line,
                                margin:
                                  next === 'none'
                                    ? null
                                    : {
                                        kind: next,
                                        value: line.margin?.value ?? (next === 'percent' ? 10 : 1),
                                      },
                              })
                            }
                          />
                          {line.margin !== null && (
                            <input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              aria-label={
                                line.margin.kind === 'percent'
                                  ? t`Margin in percent: ${name}`
                                  : t`Margin in parts: ${name}`
                              }
                              value={line.margin.value}
                              onChange={(event) =>
                                line.margin !== null &&
                                change(index, {
                                  ...line,
                                  margin: {
                                    kind: line.margin.kind,
                                    value: whole(event.target.value, 0),
                                  },
                                })
                              }
                              className={NUMBER_FIELD}
                            />
                          )}
                        </span>
                      ) : line.margin === null ? (
                        <span className="text-muted">{t`None`}</span>
                      ) : line.margin.kind === 'percent' ? (
                        <span className="mono">{line.margin.value} %</span>
                      ) : (
                        <span className="mono">
                          {line.margin.value} {t`parts`}
                        </span>
                      )}
                    </td>
                    <td className="mono px-3 py-2 text-right whitespace-nowrap">
                      {required} + <span className={extra > 0 ? 'text-brass-hi' : ''}>{extra}</span>
                    </td>
                    {manage && (
                      <td className="px-1 py-1 text-right">
                        <Button
                          variant="quietDanger"
                          size="icon"
                          aria-label={t`Remove line: ${name}`}
                          onPress={() => onChange(lines.filter((_, i) => i !== index))}
                        >
                          <TrashCan size={16} aria-hidden="true" />
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {manage && free.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <PartSelect
            label={t`Add a part`}
            layout="stacked"
            parts={free}
            products={products}
            value={adding}
            onChange={setAdding}
          />
          <Button
            isDisabled={adding === ''}
            onPress={() => {
              onChange([...lines, { partId: adding, quantity: 1, margin: null }]);
              setAdding('');
            }}
          >
            <Add size={16} aria-hidden="true" />
            <Trans>Add</Trans>
          </Button>
          <span className="pb-3 text-meta text-muted">
            <Trans>A part appears once in a product.</Trans>
          </span>
        </div>
      )}
    </div>
  );
}
