/**
 * The tabs of a page over a rule, packed closer on a phone. Should they still not fit, they scroll
 * sideways on a phone and take another row on a computer, where a hidden scrollbar would leave the
 * last ones cut and out of a mouse's reach. The padding keeps the current tab's underline on the
 * rule inside the scrolling box.
 */
export const PAGE_TAB_LIST_CLASS =
  'flex overflow-x-auto border-rule border-b pb-px [scrollbar-width:none] desk:flex-wrap desk:gap-1';

/** A tab of a page: a quiet label, the current one underlined in brass. */
export const PAGE_TAB_CLASS =
  '-mb-px inline-flex min-h-11 shrink-0 cursor-pointer items-center border-transparent border-b-2 px-2 font-medium text-muted outline-brass-hi hover:text-text data-[selected]:border-brass data-[selected]:text-text data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 desk:px-3';

/** The rule under the tabs stands for the first section's own, so that one has none. */
export const PAGE_TAB_PANEL_CLASS =
  'flex flex-col gap-6 rounded-control outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-4 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0';
