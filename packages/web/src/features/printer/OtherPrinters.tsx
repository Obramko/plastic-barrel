import { CarouselHorizontal, ChevronLeft, ChevronRight } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import type { Place, PrinterView } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDevice } from '../../app/device.ts';
import { buttonClass } from '../../ui/Button.tsx';
import { matches } from '../farm/farmFilters.ts';
import { around, type PrinterListSearch, walkList } from '../farm/farmOrder.ts';
import { useFilterFacts } from '../farm/useFilterFacts.ts';
import type { PrinterTab } from './printerTabs.ts';

interface NeighbourLinkProps {
  printer: PrinterView;
  direction: 'previous' | 'next';
  search: PrinterListSearch;
  tab: PrinterTab;
}

/** A link to a neighbour's printer page: its name and an arrow on a computer, the arrow alone on a phone. */
function NeighbourLink({ printer, direction, search, tab }: NeighbourLinkProps) {
  const { t } = useLingui();
  const phone = useDevice() === 'phone';
  const { name } = printer;
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  const icon = <Icon size={16} aria-hidden="true" />;
  const text = phone ? null : <span className="max-w-40 truncate">{name}</span>;
  return (
    <Link
      to="/printers/$printerId"
      params={{ printerId: printer.id }}
      search={{ ...search, ...(tab === 'overview' ? {} : { tab }) }}
      // Moving along the list replaces the address, so Back leaves the printer pages in one step.
      replace
      aria-label={
        direction === 'previous' ? t`Previous printer: ${name}` : t`Next printer: ${name}`
      }
      className={buttonClass('plain', phone ? 'icon' : 'md')}
    >
      {direction === 'previous' ? icon : text}
      {direction === 'previous' ? text : icon}
    </Link>
  );
}

export interface OtherPrintersProps {
  printerId: string;
  printers: PrinterView[];
  places: Place[];
  search: PrinterListSearch;
  tab: PrinterTab;
}

/**
 * The way along the farm from the printer page: previous and next, which a list of this printer
 * alone does not have (spec 12.16), and the walk-through, which starts here. A printer outside the
 * tag walks the whole farm, so its walk-through does too.
 */
export function OtherPrinters({ printerId, printers, places, search, tab }: OtherPrintersProps) {
  const { t } = useLingui();
  const facts = useFilterFacts(useNow(), search.model !== undefined);
  const list = walkList(printers, places, search, facts, printerId);
  const { before, after } = around(list, printerId, 1);
  const [previous] = before;
  const [next] = after;
  const phone = useDevice() === 'phone';
  // A printer outside the filters starts a walk of the whole farm: the walk keeps only those that pass.
  const self = printers.find((printer) => printer.id === printerId);
  const narrowed =
    list.length < printers.length && self !== undefined && matches(self, search, facts);
  const walkTitle = t({ context: 'walk-through button', message: 'Walk-through' });
  return (
    <nav aria-label={t`Other printers`} className="flex items-center gap-1 desk:gap-2">
      {previous !== undefined && next !== undefined && (
        <>
          <NeighbourLink printer={previous} direction="previous" search={search} tab={tab} />
          <NeighbourLink printer={next} direction="next" search={search} tab={tab} />
        </>
      )}
      <Link
        to="/walk"
        search={{ ...(narrowed ? search : {}), printer: printerId, back: printerId }}
        aria-label={walkTitle}
        className={buttonClass('quiet', phone ? 'icon' : 'md')}
      >
        <CarouselHorizontal size={16} aria-hidden="true" />
        {!phone && walkTitle}
      </Link>
    </nav>
  );
}
