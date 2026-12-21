import { I18nProvider } from '@lingui/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '../i18n/i18n.ts';
import { resetReloading } from './build.ts';
import { ROUTER_DEFAULTS } from './router.tsx';

/** A router with the app's defaults and two pages that load on demand: one fails, one never ends. */
function renderLazyPage(path: string) {
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/broken',
      component: lazyRouteComponent(() => Promise.reject(new Error('The cat ate the chunk'))),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/gone',
      // The styles of an older build that the server no longer has.
      component: lazyRouteComponent(() =>
        Promise.reject(new TypeError('Unable to preload CSS for /assets/FarmPage-old.css')),
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/slow',
      component: lazyRouteComponent(() => new Promise<never>(() => {})),
    }),
  ]);
  const router = createRouter({
    ...ROUTER_DEFAULTS,
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <I18nProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nProvider>,
  );
}

describe('pages that load on demand', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    resetReloading();
  });

  it('say in Ukrainian that a page did not load, and reload on request', async () => {
    activateLocale('uk');
    const reload = vi.fn();
    vi.stubGlobal('location', { ...location, reload });
    renderLazyPage('/broken');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не вдалося відкрити цю сторінку. Перевірте з’єднання й перезавантажте її.',
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Перезавантажити' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reload once by themselves when their code is gone, and show the error the next time', async () => {
    activateLocale('en');
    const reload = vi.fn();
    vi.stubGlobal('location', { ...location, reload });
    const first = renderLazyPage('/gone');
    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
    first.unmount();

    // The reloaded page fails the same way within the minute: no loop.
    resetReloading();
    renderLazyPage('/gone');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open this page.');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('say in Ukrainian that a page is loading', async () => {
    activateLocale('uk');
    renderLazyPage('/slow');
    expect(await screen.findByRole('status', {}, { timeout: 3000 })).toHaveTextContent(
      'Завантаження…',
    );
  });

  it('load a page when a link to it is hovered or focused', () => {
    expect(ROUTER_DEFAULTS.defaultPreload).toBe('intent');
  });
});
