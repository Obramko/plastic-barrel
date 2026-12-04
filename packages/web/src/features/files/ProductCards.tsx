import { Add, ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { ComboBox } from '../../ui/ComboBox.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { Chip } from '../production/bits.tsx';
import {
  allInOne,
  type CardRow,
  cardRows,
  eachOwn,
  type FilePart,
  loose,
  movePart,
  type Product,
  type ProductCard,
  type ProductDraft,
  productOf,
  renameCard,
  setQuantity,
} from './linkProducts.ts';

const NONE = 'none';
const NEW = 'new';

function MoveMenu({
  part,
  others,
  onMove,
}: {
  part: string;
  others: ProductCard[];
  onMove: (target: string | null) => void;
}) {
  const { t } = useLingui();
  const item =
    'flex min-h-11 cursor-pointer items-center rounded-control px-3 py-2 text-text outline-none data-[focused]:bg-surface-hover';
  return (
    <MenuTrigger>
      <Button variant="quiet" aria-label={t`Move ${part}`}>
        {t`Move`}
        <ChevronDown size={14} aria-hidden="true" />
      </Button>
      <Popover
        placement="bottom end"
        className="surface w-72 max-w-[calc(100vw-2rem)] p-1 shadow-surface"
      >
        <Menu
          className="outline-none"
          onAction={(key) => onMove(key === NONE ? null : String(key))}
        >
          {others.map((card) => (
            <MenuItem key={card.key} id={card.key} className={item}>
              {card.name}
            </MenuItem>
          ))}
          <MenuItem id={NEW} className={item}>{t`New product`}</MenuItem>
          <MenuItem id={NONE} className={item}>{t`No product`}</MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function PartRow({
  row,
  canManage,
  others,
  onMove,
  onQuantity,
}: {
  row: CardRow;
  canManage: boolean;
  others: ProductCard[];
  onMove: (target: string | null) => void;
  onQuantity: (quantity: number) => void;
}) {
  const { t } = useLingui();
  const count = row.count;
  const name = row.name;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-rule border-t py-1.5 desk:grid-cols-[minmax(0,1fr)_auto_auto]">
      <span className="col-span-2 flex min-w-0 flex-col desk:col-span-1">
        <span className="break-words font-medium">{name}</span>
        <span className="text-meta text-muted">
          {row.onProduct
            ? t`${count} in the file, already in the product`
            : t`${count} in the file`}
        </span>
      </span>
      {!row.onProduct && canManage && (
        <>
          <NumberField
            label={t`How many ${name} in one product`}
            labelSize="small"
            minValue={1}
            maxValue={10000}
            incrementLabel={t`One more`}
            decrementLabel={t`One fewer`}
            value={row.quantity}
            onChange={onQuantity}
          />
          <MoveMenu part={name} others={others} onMove={onMove} />
        </>
      )}
    </div>
  );
}

/**
 * Which products take the file's parts (F86, decision 9). One product and several are the same
 * screen: a card each, and a part moves with its own button.
 */
export function ProductCards({
  parts,
  products,
  draft,
  canManage,
  onChange,
}: {
  parts: readonly FilePart[];
  products: readonly Product[];
  draft: ProductDraft;
  canManage: boolean;
  onChange: (draft: ProductDraft) => void;
}) {
  const { t } = useLingui();
  const left = loose(draft, parts, products);
  const named = draft.cards.filter((card) => card.name.trim() !== '');
  const matching = (product: Product) =>
    parts.filter((part) => product.lines.some((line) => line.partId === part.partId)).length;
  const options = [...products]
    .sort((a, b) => matching(b) - matching(a))
    .map((product) => ({ id: product.id, label: product.name }));
  const held = new Set(Object.values(draft.placed));
  const free = parts.filter((part) => !cardsHave(draft, part, products));
  const several = held.size > 1;

  const move = (part: FilePart, target: string | null) =>
    onChange(movePart(draft, part.key, target, parts));

  return (
    <div className="flex flex-col gap-3">
      {draft.cards.map((card) => {
        const product = productOf(card, products);
        const fresh = product === undefined && card.name.trim() !== '';
        const rows = cardRows(draft, card, parts, products);
        const counts = rows.map((row) => row.count);
        const quantities = rows.map((row) => row.quantity);
        const others = named.filter((other) => other.key !== card.key);
        return (
          <section
            key={card.key}
            className={
              card.name.trim() === ''
                ? 'flex flex-col'
                : 'flex flex-col rounded-control border border-rule p-3'
            }
          >
            <div className="flex items-end gap-2.5">
              <div className="min-w-0 grow">
                {canManage ? (
                  <ComboBox
                    label={t`Product`}
                    value={card.name}
                    onChange={(name) =>
                      onChange(renameCard(draft, card.key, name, parts, products))
                    }
                    options={options}
                    placeholder={t`No product`}
                    footer={t`A name that is not on the list makes a new product.`}
                  />
                ) : (
                  <Select
                    layout="stacked"
                    label={t`Product`}
                    options={[
                      { id: '', label: t`No product` },
                      ...options.map(({ label }) => ({ id: label, label })),
                    ]}
                    value={card.name}
                    onChange={(name) =>
                      onChange(renameCard(draft, card.key, name, parts, products, false))
                    }
                  />
                )}
              </div>
              {fresh && (
                <span className="pb-2.5">
                  <Chip tone="brass">{t({ message: 'new', context: 'product' })}</Chip>
                </span>
              )}
            </div>
            {rows.length > 0 && (
              <div className="mt-2 flex flex-col">
                {rows.map((row) => (
                  <PartRow
                    key={row.key}
                    row={row}
                    canManage={canManage}
                    others={others}
                    onMove={(target) => move(row, target)}
                    onQuantity={(quantity) => onChange(setQuantity(draft, row.key, quantity))}
                  />
                ))}
              </div>
            )}
            {fresh && rows.length > 1 && (
              <p className="m-0 pt-1 text-meta text-muted">
                {t`The file has ${counts.join(', ')}, so one product takes ${quantities.join(', ')}.`}
              </p>
            )}
          </section>
        );
      })}
      {named.length > 0 && left.length > 0 && (
        <section className="flex flex-col rounded-control border border-rule border-dashed p-3">
          <span className="pb-2 font-medium">{t`No product`}</span>
          {left.map((part) => (
            <PartRow
              key={part.key}
              row={{ ...part, quantity: 1, onProduct: false }}
              canManage={canManage}
              others={named}
              onMove={(target) => move(part, target)}
              onQuantity={() => undefined}
            />
          ))}
          {canManage && (
            <p className="m-0 pt-1 text-meta text-muted">
              {t`Move it into a product and the product’s orders ask for it too.`}
            </p>
          )}
        </section>
      )}
      {named.length === 0 && (
        <p className="m-0 text-meta text-muted">
          {t`In the Print dialog this plate shows under “No product”.`}
        </p>
      )}
      {canManage && parts.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {named.length === 0 ? (
            <Button
              variant="plain"
              onPress={() => {
                const key = draft.cards[0]?.key ?? '';
                onChange(renameCard(draft, key, parts[0]?.name ?? '', parts, products));
              }}
            >
              <Add size={16} aria-hidden="true" />
              {t`New product from these parts`}
            </Button>
          ) : (
            <>
              {left[0] !== undefined && (
                <Button
                  variant="plain"
                  onPress={() => onChange(movePart(draft, left[0]?.key ?? '', NEW, parts))}
                >
                  <Add size={16} aria-hidden="true" />
                  {t`New product`}
                </Button>
              )}
              {free.length > 1 &&
                (several ? (
                  <Button
                    variant="plain"
                    onPress={() => onChange(allInOne(draft, parts, products))}
                  >
                    {t`All in one product`}
                  </Button>
                ) : (
                  <Button variant="plain" onPress={() => onChange(eachOwn(draft, parts, products))}>
                    {t`Each part its own product`}
                  </Button>
                ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function cardsHave(draft: ProductDraft, part: FilePart, products: readonly Product[]): boolean {
  return draft.cards.some((card) =>
    productOf(card, products)?.lines.some((line) => line.partId === part.partId),
  );
}
