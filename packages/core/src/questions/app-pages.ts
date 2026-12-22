import type { Language } from '../settings.ts';

/** A page of the app an answer may link to. */
export interface AppPage {
  path: string;
  name: Record<Language, string>;
  /** Any one of these opens it; none for a page everyone has. */
  permissions: readonly string[];
}

/** The pages people are sent to, as the app's menu names them. */
export const APP_PAGES: readonly AppPage[] = [
  { path: '/', name: { en: 'Farm', uk: 'Ферма' }, permissions: [] },
  { path: '/orders', name: { en: 'Orders', uk: 'Замовлення' }, permissions: ['orders.view'] },
  { path: '/queues', name: { en: 'Queues', uk: 'Черги' }, permissions: ['queues.view'] },
  { path: '/calendar', name: { en: 'Calendar', uk: 'Календар' }, permissions: ['presence.view'] },
  { path: '/plates', name: { en: 'Plates', uk: 'Плити' }, permissions: ['catalog.view'] },
  { path: '/filaments', name: { en: 'Filaments', uk: 'Філаменти' }, permissions: ['catalog.view'] },
  { path: '/rejects', name: { en: 'Rejects', uk: 'Брак' }, permissions: ['rejects.view'] },
  {
    path: '/farm/edit',
    name: { en: 'Printers and places', uk: 'Принтери й місця' },
    permissions: ['printers.manage'],
  },
  {
    path: '/access',
    name: { en: 'Access', uk: 'Доступ' },
    permissions: ['users.manage', 'roles.manage'],
  },
  {
    path: '/settings',
    name: { en: 'Farm settings', uk: 'Налаштування ферми' },
    permissions: ['settings.manage'],
  },
  { path: '/account', name: { en: 'Account', uk: 'Акаунт' }, permissions: [] },
];
