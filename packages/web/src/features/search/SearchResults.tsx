import {
  Box,
  type CarbonIconType,
  Cube,
  Document,
  List,
  ListNumbered,
  Printer,
  User,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link, type LinkProps } from '@tanstack/react-router';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
} from 'react';
import { type Me, useApi } from '../../app/api.ts';
import { flatItems, useNavItems } from '../../app/navItems.tsx';
import { printersQuery } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useStateLook } from '../farm/states.tsx';
import { useQueueName } from '../queues/queueText.ts';
import type { FieldList } from './QuickSearch.tsx';
import { arrange, type Findings, type Found, findingsOf, type Kind } from './results.ts';
import { type SearchHit, type SearchKind, searchQuery } from './searchQuery.ts';

/** How long after the last letter the farm is asked. */
const PAUSE_MS = 150;

const ICONS: Record<SearchKind, CarbonIconType> = {
  printer: Printer,
  order: List,
  product: Box,
  part: Cube,
  plate: Document,
  customer: User,
  queue: ListNumbered,
};

/** The keys held with Enter: the browser opens a new tab for Ctrl, or for Cmd on a Mac. */
type Held = Pick<globalThis.KeyboardEvent, 'ctrlKey' | 'metaKey'>;

/** The chosen row and the sections shown whole, for the results of one text. */
interface Touched {
  text: string | null;
  active: number;
  opened: ReadonlySet<Kind | null>;
}
const UNTOUCHED: Touched = { text: null, active: 0, opened: new Set() };

/** Each kind as the heading of its section, and as one word beside a row of the one list. */
function useKindWords(): Record<Kind, { title: string; one: string }> {
  const { t } = useLingui();
  return {
    page: { title: t`Pages`, one: t({ message: 'page', context: 'a search result' }) },
    printer: { title: t`Printers`, one: t({ message: 'printer', context: 'a search result' }) },
    order: { title: t`Orders`, one: t({ message: 'order', context: 'a search result' }) },
    product: { title: t`Products`, one: t({ message: 'product', context: 'a search result' }) },
    part: { title: t`Parts`, one: t({ message: 'part', context: 'a search result' }) },
    plate: { title: t`Plates`, one: t({ message: 'plate', context: 'a search result' }) },
    customer: { title: t`Customers`, one: t({ message: 'customer', context: 'a search result' }) },
    queue: { title: t`Queues`, one: t({ message: 'queue', context: 'a search result' }) },
  };
}

/** Where a row leads. A customer has no page yet, so it leads to its line among the customers. */
function linkOf(found: Found): LinkProps {
  if (found.kind === 'page') return { to: found.item.to };
  const { id, owner } = found.hit;
  switch (found.kind) {
    case 'printer':
      return { to: '/printers/$printerId', params: { printerId: id } };
    case 'order':
      return { to: '/orders/$orderId', params: { orderId: id } };
    case 'product':
      return { to: '/products/$productId', params: { productId: id } };
    case 'part':
      return { to: '/parts/$partId', params: { partId: id } };
    case 'plate':
      return { to: '/plates/$plateId', params: { plateId: id } };
    case 'customer':
      return { to: '/products', search: { customer: id } };
    case 'queue':
      return owner?.kind === 'printer'
        ? { to: '/printers/$printerId', params: { printerId: owner.id }, search: { tab: 'queues' } }
        : { to: '/queues', search: { queue: id, ...(owner && { location: owner.id }) } };
  }
}

/** What an order's row says of it: closed or paused, or how much is made. */
function useOrderNote(): (hit: SearchHit) => string | null {
  const { t } = useLingui();
  return ({ state, progress }) => {
    if (state === 'done') return t({ message: 'Done', context: 'order state' });
    if (state === 'cancelled') return t({ message: 'Cancelled', context: 'order state' });
    if (state === 'paused') return t({ message: 'Paused', context: 'order state' });
    if (progress === undefined) return null;
    return t`${progress.made} of ${progress.quantity}`;
  };
}

function PrinterState({ id }: { id: string }) {
  const printers = useQuery(printersQuery(useApi()));
  const look = useStateLook();
  const printer = printers.data?.find((one) => one.id === id);
  return printer === undefined ? null : <StatusMark {...look(printer.state)} />;
}

export interface SearchResultsProps {
  me: Me;
  text: string;
  /** Takes the field's key presses while the results are here. */
  keys: RefObject<((event: KeyboardEvent) => void) | null>;
  /** Enter was pressed before this code arrived. */
  enteredEarly: boolean;
  onList: (list: FieldList | null) => void;
  onClose: () => void;
}

/** What the search found, under the field: rows that open what they name (quick search spec 4 to 6). */
export function SearchResults({
  me,
  text,
  keys,
  enteredEarly,
  onList,
  onClose,
}: SearchResultsProps) {
  const { t } = useLingui();
  const wanted = text.trim();
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    if (wanted === asked) return;
    const timer = setTimeout(() => setAsked(wanted), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wanted, asked]);
  const query = useQuery(searchQuery(useApi(), asked));

  const nav = useNavItems(me);
  const items = [
    ...flatItems(nav.main),
    ...nav.production.items,
    ...nav.production.catalog.items,
    ...nav.production.scheduler.items,
    ...flatItems(nav.setup),
    nav.account,
  ];
  const view = useSettings().data?.effective.searchResults ?? 'sections';

  // The newest text there is something to show for; the results of the text before stay until then.
  const failed = query.isError;
  const settled = failed ? asked : (query.data?.text ?? null);
  const findings: Findings | null =
    wanted === '' || settled === null
      ? null
      : findingsOf(settled, items, failed ? null : (query.data?.answer ?? null));

  // What a person did with the results of one text ends with that text, also when they type it again.
  const [touched, setTouched] = useState(UNTOUCHED);
  const [typed, setTyped] = useState(wanted);
  if (typed !== wanted) {
    setTyped(wanted);
    setTouched(UNTOUCHED);
  }
  const { active, opened } = touched.text === settled ? touched : UNTOUCHED;
  const setActive = (next: number) => setTouched({ text: settled, active: next, opened });

  const groups = findings === null ? [] : arrange(findings, view, opened);
  const count = groups.reduce((sum, { rows, more }) => sum + rows.length + (more > 0 ? 1 : 0), 0);
  const listId = useId();
  const rowId = (index: number) => `${listId}-${index}`;
  const activeId = count === 0 ? null : rowId(active);

  function press(index: number, held: Held) {
    const row = document.getElementById(rowId(index));
    row?.dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true, ...held }),
    );
  }

  // Enter that came before the results of what is typed waits for them, then opens the first.
  const [entered, setEntered] = useState<{ text: string; held: Held } | null>(
    enteredEarly ? { text: wanted, held: { ctrlKey: false, metaKey: false } } : null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `press` is made anew on every render
  useEffect(() => {
    if (entered === null) return;
    if (entered.text !== wanted) setEntered(null);
    else if (settled === wanted) {
      setEntered(null);
      if (count > 0) press(0, entered.held);
    }
  }, [entered, wanted, settled, count]);

  useLayoutEffect(() => {
    keys.current = (event) => {
      // Enter and the arrows belong to an input method while it composes a word.
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (count === 0) return;
        const next = (active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
        setActive(next);
        document.getElementById(rowId(next))?.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' && wanted !== '') {
        event.preventDefault();
        const held = { ctrlKey: event.ctrlKey, metaKey: event.metaKey };
        if (settled === wanted) press(active, held);
        else {
          setAsked(wanted);
          setEntered({ text: wanted, held });
        }
      }
    };
    return () => {
      keys.current = null;
    };
  });

  const filled = count > 0;
  useEffect(() => onList(filled ? { listId, activeId } : null), [onList, filled, listId, activeId]);

  const words = useKindWords();
  const found = groups.reduce((sum, group) => sum + group.rows.length, 0);
  let index = -1;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps the focus in the field
    <div
      onMouseDown={keepFocus}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <Note
        wanted={wanted}
        findings={findings}
        failed={failed && wanted !== ''}
        waiting={settled !== wanted}
      />
      {filled && (
        <>
          <p role="status" className="sr-only">
            {t`${plural(found, { one: '# result', other: '# results' })}`}
          </p>
          <div id={listId} role="listbox" aria-label={t`Search results`} className="flex flex-col">
            {groups.map(({ kind, rows, more, tooMany }) => (
              <RowGroup key={kind ?? 'all'} title={kind === null ? null : words[kind].title}>
                {rows.map((row) => {
                  index += 1;
                  const at = index;
                  return (
                    <Row
                      key={row.kind === 'page' ? row.item.to : `${row.kind}-${row.hit.id}`}
                      id={rowId(at)}
                      found={row}
                      word={kind === null ? words[row.kind].one : null}
                      active={at === active}
                      onPoint={() => at !== active && setActive(at)}
                      onOpen={onClose}
                    />
                  );
                })}
                {more > 0 && (
                  <MoreRow
                    id={rowId(++index)}
                    active={index === active}
                    label={kind === null ? t`Show more` : t`${more} more`}
                    onOpen={() =>
                      setTouched({ text: settled, active, opened: new Set([...opened, kind]) })
                    }
                  />
                )}
                {tooMany !== null && (
                  <div role="presentation" className="px-3 py-2 text-meta text-muted">
                    <Trans>
                      {rows.length} of {tooMany}, type more to narrow it
                    </Trans>
                  </div>
                )}
              </RowGroup>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The line over the results: what to type, that it is searching, or why there is nothing. */
function Note({
  wanted,
  findings,
  failed,
  waiting,
}: {
  wanted: string;
  findings: Findings | null;
  failed: boolean;
  waiting: boolean;
}) {
  const line = 'm-0 px-3 py-2 text-muted break-words';
  if (wanted === '') {
    return (
      <p className={line}>
        <Trans>Type part of a name: a printer, a plate, an order, a page.</Trans>
      </p>
    );
  }
  if (failed) {
    return (
      <p role="alert" className={line}>
        <Trans>Could not search the farm.</Trans>
      </p>
    );
  }
  if (findings === null) {
    return (
      <p role="status" className={line}>
        <Trans>Searching…</Trans>
      </p>
    );
  }
  if (findings.pages.length === 0 && findings.sections.length === 0) {
    // Until the answer for what is typed now is here, the words before it found nothing.
    return (
      <p role="status" className={line}>
        {waiting ? <Trans>Searching…</Trans> : <Trans>Nothing found for “{wanted}”.</Trans>}
      </p>
    );
  }
  if (!waiting && findings.query !== wanted) {
    return (
      <p role="status" className={line}>
        <Trans>Results for “{findings.query}”: as typed there are none.</Trans>
      </p>
    );
  }
  return null;
}

function RowGroup({ title, children }: { title: string | null; children: ReactNode }) {
  const id = useId();
  if (title === null) return children;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of options in a list box is no fieldset
    <div role="group" aria-labelledby={id} className="flex flex-col">
      <div id={id} role="presentation" className="px-3 pt-3 pb-1 font-medium text-meta text-muted">
        {title}
      </div>
      {children}
    </div>
  );
}

const ROW =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 py-1.5 text-text no-underline outline-none aria-selected:bg-brass-tint aria-selected:shadow-[inset_0_0_0_1px_var(--color-brass)]';

/** Keeps the focus in the field when anything under it is clicked, so typing goes on. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function Row({
  id,
  found,
  word,
  active,
  onPoint,
  onOpen,
}: {
  id: string;
  found: Found;
  /** What the thing is, where no heading says it. */
  word: string | null;
  active: boolean;
  onPoint: () => void;
  onOpen: () => void;
}) {
  const { t } = useLingui();
  const queueName = useQueueName();
  const orderNote = useOrderNote();
  const Icon = found.kind === 'page' ? found.item.icon : ICONS[found.kind];
  let name = '';
  let aside: string | null = null;
  let note: string | null = null;
  if (found.kind === 'page') name = found.item.label;
  else {
    const { hit } = found;
    name = hit.name ?? queueName({ name: null, preset: hit.preset ?? null });
    const mergedNames = hit.aside;
    aside =
      found.kind === 'part' && mergedNames !== null ? t`Merged from: ${mergedNames}` : mergedNames;
    if (found.kind === 'order') note = orderNote(hit);
    else if (hit.archived) note = t`archived`;
  }
  // Beside the kind there is no room for a note, so it joins the second line.
  const second = word === null ? aside : [aside, note].filter((part) => part !== null).join(', ');
  return (
    <Link
      {...linkOf(found)}
      id={id}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      onMouseMove={onPoint}
      onClick={(event) => {
        // With a key held the browser opens a new tab, and the search stays for the next one.
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onOpen();
      }}
      className={ROW}
    >
      <Icon size={16} aria-hidden="true" className="shrink-0 text-muted" />
      <span className="flex min-w-0 grow flex-col">
        <span className="break-words font-medium">{name}</span>
        {second !== null && second !== '' && (
          <span className="truncate text-meta text-muted">{second}</span>
        )}
      </span>
      {found.kind === 'printer' && <PrinterState id={found.hit.id} />}
      {(word ?? note) !== null && (
        <span className="shrink-0 text-meta text-muted">{word ?? note}</span>
      )}
    </Link>
  );
}

function MoreRow({
  id,
  active,
  label,
  onOpen,
}: {
  id: string;
  active: boolean;
  label: string;
  onOpen: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field takes the keys and presses the row
    <div
      id={id}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      onClick={onOpen}
      className={`${ROW} pl-10 font-medium text-brass-hi`}
    >
      {label}
    </div>
  );
}
