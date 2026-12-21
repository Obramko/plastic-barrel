import { I18nProvider } from '@lingui/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale, i18n } from '../i18n/i18n.ts';
import { BuildContext, BuildWatch, resetReloading } from './build.ts';
import { NewVersionLine, useLoadNewBuildOnNavigation } from './NewBuild.tsx';

function Frame() {
  useLoadNewBuildOnNavigation();
  return (
    <>
      <NewVersionLine />
      <Outlet />
    </>
  );
}

function renderApp(watch: BuildWatch) {
  const rootRoute = createRootRoute({ component: Frame });
  const page = (path: string) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => <p>{path}</p> });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page('/'), page('/printers')]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <I18nProvider i18n={i18n}>
      <BuildContext value={watch}>
        <RouterProvider router={router} />
      </BuildContext>
    </I18nProvider>,
  );
  return router;
}

describe('a new build on the server', () => {
  let reload: ReturnType<typeof vi.fn>;
  let assign: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    activateLocale('en');
    reload = vi.fn();
    assign = vi.fn();
    vi.stubGlobal('location', { ...location, reload, assign });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    resetReloading();
  });

  it('says nothing while the page runs the build the server serves', async () => {
    const watch = new BuildWatch('whiskers-1');
    watch.setServer('whiskers-1');
    const router = renderApp(watch);
    expect(await screen.findByText('/')).toBeInTheDocument();
    expect(screen.queryByText(/new version/)).toBeNull();
    await act(() => router.navigate({ to: '/printers' }));
    expect(reload).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('offers a reload in a quiet line, in Ukrainian too', async () => {
    activateLocale('uk');
    const watch = new BuildWatch('whiskers-1');
    renderApp(watch);
    expect(await screen.findByText('/')).toBeInTheDocument();
    act(() => watch.setServer('whiskers-2'));
    expect(screen.getByRole('status')).toHaveTextContent('Доступна нова версія застосунку.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Перезавантажити' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('loads the next page in full, and only when the path changes', async () => {
    const watch = new BuildWatch('whiskers-1');
    const router = renderApp(watch);
    expect(await screen.findByText('/')).toBeInTheDocument();
    act(() => watch.setServer('whiskers-2'));
    await act(() => router.navigate({ to: '/', search: { tab: 'cats' } as never }));
    expect(assign).not.toHaveBeenCalled();
    await act(() => router.navigate({ to: '/printers', search: { place: 'attic' } as never }));
    // The address may not have changed yet, so the page asked for is loaded by its own address.
    expect(assign).toHaveBeenCalledExactlyOnceWith('/printers?place=attic');
    expect(reload).not.toHaveBeenCalled();
  });
});
