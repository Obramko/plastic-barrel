import { Fragment, type ReactNode } from 'react';

export interface SectionListProps<K extends string> {
  label: string;
  /**
   * With `group`, a heading names the sections from there on, such as "Farm"; a phone leaves it out.
   * A `badge` stands after the label, such as a count of what needs a person there.
   */
  sections: readonly { id: K; label: string; group?: string; badge?: ReactNode }[];
  current: K;
  onChange: (section: K) => void;
  children: ReactNode;
}

/**
 * A page part with several sections (README rule 1): a list of them on the left and the chosen one
 * beside it; on a phone the list becomes a row of buttons above the content. Never tabs in tabs.
 */
export function SectionList<K extends string>({
  label,
  sections,
  current,
  onChange,
  children,
}: SectionListProps<K>) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 desk:grid-cols-[13rem_minmax(0,1fr)]">
      <nav aria-label={label}>
        <ul className="m-0 flex list-none gap-1 overflow-x-auto p-0 desk:flex-col">
          {sections.map((entry, index) => (
            <Fragment key={entry.id}>
              {entry.group !== undefined && entry.group !== sections[index - 1]?.group && (
                <li
                  className={`hidden px-3 pb-1 font-medium text-faint text-meta desk:block ${index === 0 ? '' : 'pt-3'}`}
                >
                  {entry.group}
                </li>
              )}
              <li>
                <button
                  type="button"
                  aria-current={entry.id === current ? 'page' : undefined}
                  onClick={() => onChange(entry.id)}
                  className="flex min-h-11 w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-control border-0 bg-transparent px-3 text-left font-medium text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-brass-hi aria-[current=page]:bg-brass-tint aria-[current=page]:text-brass-hi"
                >
                  <span className="grow">{entry.label}</span>
                  {entry.badge}
                </button>
              </li>
            </Fragment>
          ))}
        </ul>
      </nav>
      <div className="flex min-w-0 flex-col gap-6">{children}</div>
    </div>
  );
}
