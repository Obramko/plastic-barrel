import { matchOf, type SearchMatch } from '@plastic-barrel/core';
import type { NavItem } from '../../app/navItems.tsx';

/**
 * What each page goes by in the menu, in both languages, whatever the interface shows: a farm where
 * people use either one says either name (quick search spec 9). A test holds it to the catalogs.
 */
export const PAGE_NAMES: Record<NavItem['to'], readonly string[]> = {
  '/': ['Farm', 'Ферма'],
  '/condition': ['Printer condition', 'Стан принтерів'],
  '/notifications': ['Notifications', 'Сповіщення'],
  '/calendar': ['Calendar', 'Календар'],
  '/print-schedule': ['Print schedule', 'Розклад друку'],
  '/orders': ['Orders', 'Замовлення'],
  '/queues': ['Queues', 'Черги'],
  '/needs-details': ['Needs details', 'Потребує уточнення'],
  '/rejects': ['Rejects', 'Брак'],
  '/parts': ['Parts', 'Деталі'],
  '/products': ['Products', 'Вироби'],
  '/plates': ['Plates', 'Плити'],
  '/filaments': ['Filaments', 'Філаменти'],
  '/print-blocks': ['Print blocks', 'Блокування друку'],
  '/decision-log': ['Decision log', 'Журнал рішень'],
  '/farm/edit': ['Printers and places', 'Принтери й місця'],
  '/printer-models': ['Printer models', 'Моделі принтерів'],
  '/access': ['Access', 'Доступ'],
  '/settings': ['Farm settings', 'Налаштування ферми'],
  '/more': ['More', 'Ще'],
  '/account': ['Account', 'Акаунт'],
};

export interface PageHit {
  item: NavItem;
  match: SearchMatch;
}

/** The pages among `items` whose name in either language matches the text, in the menu's order. */
export function findPages(text: string, items: readonly NavItem[]): PageHit[] {
  return items.flatMap((item) => {
    const matches = PAGE_NAMES[item.to].map((name) => matchOf(text, name));
    const match = (['start', 'word', 'inside'] as const).find((one) => matches.includes(one));
    return match === undefined ? [] : [{ item, match }];
  });
}
