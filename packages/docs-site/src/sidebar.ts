import { sitePath } from './links.ts';

/** A group of the sidebar: a heading of the table of contents and the pages listed under it. */
export interface SidebarGroup {
  text: string;
  items: { text: string; link: string }[];
}

const HEADING = /^## (.+)$/;
// A list item that starts with a link to a page: "1. [Title](path.md): what it is about".
const ITEM = /^(?:\d+\.|-) \[([^\]]+)\]\(([^)]+\.md)\)/;

/**
 * The sidebar of one language, read from the README that is its table of contents, so the site and the
 * pages on GitHub list the same pages in the same order. `dir` is the README's folder in `docs/user`,
 * empty for the English one and `uk/` for the Ukrainian one; its links are relative to it.
 */
export function sidebarFromContents(markdown: string, dir: string): SidebarGroup[] {
  const groups: SidebarGroup[] = [];
  let current: SidebarGroup | null = null;
  for (const line of markdown.split('\n')) {
    const heading = HEADING.exec(line);
    if (heading?.[1] !== undefined) {
      current = { text: heading[1].trim(), items: [] };
      groups.push(current);
      continue;
    }
    const item = ITEM.exec(line);
    if (current !== null && item?.[1] !== undefined && item[2] !== undefined) {
      current.items.push({ text: item[1], link: sitePath(`${dir}${item[2]}`) });
    }
  }
  return groups.filter((group) => group.items.length > 0);
}
