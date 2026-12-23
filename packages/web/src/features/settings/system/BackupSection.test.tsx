import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../app/App.tsx';
import { fakeFetch, me, TEST_NOW } from '../../../test/fixtures.ts';
import { REPLACING } from './BackupSection.tsx';

// Paths as strings: under jsdom, URL objects are not the ones node:fs accepts.
const DOCS = join(dirname(fileURLToPath(import.meta.url)), '../../../../../../docs/user');
const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

const MANIFEST = {
  format: 'plastic-barrel-backup',
  formatVersion: 1,
  appVersion: '0.0.0',
  createdAt: '2026-11-08T14:30:00.000Z',
  lastMigration: '0104-plate-version-projects',
  secretKeyFingerprint: 'hmac-sha256:3f0c',
};

function header(name: string, size: number): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(512);
  block.set(new TextEncoder().encode(name), 0);
  block.set(new TextEncoder().encode(`${size.toString(8).padStart(11, '0')}\0`), 124);
  block.set(new TextEncoder().encode('ustar\0'), 257);
  return block;
}

/** A small farm archive: the manifest, then a database entry. */
function archive(name = 'cat-farm.tar'): File {
  const body = new Uint8Array(new TextEncoder().encode(JSON.stringify(MANIFEST)));
  const padding = new Uint8Array((512 - (body.length % 512)) % 512);
  return new File([header('manifest.json', body.length), body, padding, header('db', 0)], name, {
    type: 'application/x-tar',
  });
}

interface Farm {
  refusal?: { code: string; message: string } | null;
  outcome?: unknown;
  /** Whether a restore must send the key. */
  needsKey?: boolean;
  missingSecrets?: Array<{ kind: string; id: string; name: string | null }>;
}

function serve(permissions: string[], farm: Farm = {}) {
  let received = 0;
  let size = 0;
  const session = (state: string, result: unknown = null) => ({
    id: '00000000-0000-4000-8000-00000000c47a',
    name: 'cat-farm.tar',
    sizeBytes: size,
    offsetBytes: received,
    partBytes: 8 * 1024 * 1024,
    state,
    result,
    error: null,
    expiresAt: TEST_NOW.toISOString(),
  });
  let finished = false;
  let missingSecrets = farm.missingSecrets ?? [];
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ roles: ['admin'], permissions }) };
    }
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: DEFAULT_SETTINGS, mine: {}, effective: DEFAULT_SETTINGS },
      };
    }
    if (path === '/api/backup/restore') {
      return {
        status: 200,
        body: {
          refusal: farm.refusal ?? null,
          waiting: false,
          outcome: farm.outcome ?? null,
          missingSecrets,
        },
      };
    }
    if (path === '/api/backup/restore/missing-secrets' && method === 'DELETE') {
      missingSecrets = [];
      return { status: 204 };
    }
    if (path === '/api/backup/restore/sessions') {
      const sent = body as { sizeBytes: number; secretKey?: string; withoutSecrets?: boolean };
      if (farm.needsKey === true && sent.secretKey === undefined && sent.withoutSecrets !== true) {
        return {
          status: 422,
          body: { error: 'needs the key', code: 'secret_key_needed' },
        };
      }
      size = sent.sizeBytes;
      return { status: 201, body: session('receiving') };
    }
    if (path.startsWith('/api/upload-sessions/')) {
      if (method === 'PATCH') {
        received += (body as { size: number }).size;
        return { status: 200, body: session('receiving') };
      }
      if (method === 'POST') {
        finished = true;
        return { status: 202, body: session('processing') };
      }
      return {
        status: 200,
        body: finished
          ? session('done', {
              createdAt: MANIFEST.createdAt,
              appVersion: '0.0.0',
              acceptedAt: '2026-11-15T12:00:00.000Z',
              restartInMs: 5000,
            })
          : session('receiving'),
      };
    }
    if (path === '/api/backup/restore/outcome') {
      return {
        status: 200,
        body: finished
          ? { state: 'restored', finishedAt: '2026-11-15T12:00:30.000Z' }
          : { state: null, finishedAt: null },
      };
    }
    if (
      path.startsWith('/api/locations') ||
      path.startsWith('/api/places') ||
      path === '/api/printers'
    ) {
      return { status: 200, body: [] };
    }
    return { status: 404 };
  });
}

const open = (fetch: typeof globalThis.fetch, at = '/settings?tab=system&section=backup') =>
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [at] })} />,
  );

const BACKUP = ['farm.backup', 'farm.restore'];

describe('Farm settings → System → Backup', () => {
  it('sits in the list beside health for an admin, and the address names it', async () => {
    open(serve(['system.view', ...BACKUP]));
    const nav = await screen.findByRole(
      'navigation',
      { name: 'Parts of the system tab' },
      { timeout: 5000 },
    );
    expect(within(nav).getByRole('button', { name: 'Backup' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('heading', { name: 'Download the farm' })).toBeVisible();
  });

  it('downloads without the key unless the person chooses it', async () => {
    const user = userEvent.setup();
    open(serve(['farm.backup']));
    const link = await screen.findByRole('link', { name: 'Download the farm' }, { timeout: 5000 });
    expect(link).toHaveAttribute('href', '/api/backup?withKey=false');
    expect(screen.getByText(/Keep PB_SECRET_KEY from the server’s .env apart/)).toBeVisible();
    await user.click(screen.getByRole('radio', { name: /With the key/ }));
    expect(link).toHaveAttribute('href', '/api/backup?withKey=true');
    // Without farm.restore there is no restore.
    expect(screen.queryByRole('heading', { name: 'Restore from an archive' })).toBeNull();
  });

  it('offers no restore on a farm that holds data, and says how to replace it', async () => {
    open(
      serve(BACKUP, {
        refusal: { code: 'farm_not_empty', message: 'The farm is not empty (printers: 3)' },
      }),
    );
    expect(
      await screen.findByText(/This farm holds data, and this page restores an empty farm only/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Choose an archive' })).toBeNull();
    const link = screen.getByRole('link', { name: /How to replace a farm that holds data/ });
    expect(link).toHaveAttribute(
      'href',
      '/docs/running-the-server/docker-compose#replacing-a-farm-that-holds-data',
    );
  });

  it.each(['en', 'uk'] as const)('links to a section the %s documentation has', (language) => {
    const page = readFileSync(join(DOCS, language, 'running-the-server/docker-compose.md'), 'utf8');
    const anchors = [...page.matchAll(/^## (.+)$/gm)].map((heading) =>
      (heading[1] ?? '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N} -]/gu, '')
        .replaceAll(' ', '-'),
    );
    expect(anchors).toContain(REPLACING[language]);
  });

  it('shows how the restore at the last start went', async () => {
    open(
      serve(BACKUP, {
        outcome: {
          state: 'failed',
          finishedAt: '2026-11-15T12:00:00.000Z',
          archiveCreatedAt: null,
          code: 'farm_in_use',
          message: 'Something else is connected to the database',
        },
      }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The restore at the last start failed/);
    expect(alert).toHaveTextContent(/Something else was connected to the database/);
  });

  it('refuses a file that is not a farm archive before sending anything', async () => {
    const user = userEvent.setup();
    const fetch = serve(BACKUP);
    const { container } = open(fetch);
    await screen.findByRole('button', { name: 'Choose an archive' }, { timeout: 5000 });
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, new File(['meow'], 'whiskers.tar', { type: 'application/x-tar' }));
    expect(await screen.findByText(/whiskers.tar is not a farm archive/)).toBeVisible();
    expect(fetch.calls.some((call) => call.path === '/api/backup/restore/sessions')).toBe(false);
  });

  it('asks for the key, sends the archive and waits for the server to restore it', async () => {
    const user = userEvent.setup();
    const fetch = serve(BACKUP, { needsKey: true });
    const { container } = open(fetch);
    await screen.findByRole('button', { name: 'Choose an archive' }, { timeout: 5000 });
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, archive());
    expect(await screen.findByText('cat-farm.tar')).toBeVisible();
    expect(screen.getByText(/by version 0\.0\.0/)).toBeVisible();
    expect(screen.getByText('Without the encryption key of its farm')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Restore from the archive' }));
    const key = await screen.findByRole('textbox', {
      name: /Encryption key of the archive’s farm/,
    });
    // Asked for, not refused yet: the description says why.
    expect(key).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/PB_SECRET_KEY from the .env of the server/)).toBeVisible();
    await user.type(key, 'Qk9PTQ==');
    await user.click(screen.getByRole('button', { name: 'Restore from the archive' }));

    // The restored farm has its own users: the page goes to the sign-in.
    expect(
      await screen.findByRole('button', { name: 'Sign in' }, { timeout: 10_000 }),
    ).toBeVisible();
    const opened = fetch.calls.filter((call) => call.path === '/api/backup/restore/sessions');
    expect(opened.at(-1)?.body).toEqual({
      name: 'cat-farm.tar',
      sizeBytes: archive().size,
      manifest: MANIFEST,
      secretKey: 'Qk9PTQ==',
    });
    expect(fetch.calls.some((call) => call.method === 'PATCH')).toBe(true);
  }, 20_000);

  it('restores without the secrets when the key is lost', async () => {
    const user = userEvent.setup();
    const fetch = serve(BACKUP, { needsKey: true });
    const { container } = open(fetch);
    await screen.findByRole('button', { name: 'Choose an archive' }, { timeout: 5000 });
    await user.upload(container.querySelector('input[type=file]') as HTMLInputElement, archive());
    const restore = () => screen.getByRole('button', { name: 'Restore from the archive' });
    await user.click(await screen.findByRole('button', { name: 'Restore from the archive' }));
    const key = () =>
      screen.queryByRole('textbox', { name: /Encryption key of the archive’s farm/ });
    await user.type(
      await screen.findByRole('textbox', { name: /Encryption key of the archive’s farm/ }),
      'half a key',
    );
    await user.click(screen.getByRole('checkbox', { name: 'I no longer have this key' }));
    expect(key()).toBeNull();
    expect(screen.getByText(/will have to be entered again/)).toBeVisible();
    await user.click(restore());
    await screen.findByRole('button', { name: 'Sign in' }, { timeout: 10_000 });
    const sent = fetch.calls.filter((call) => call.path === '/api/backup/restore/sessions');
    expect(sent.at(-1)?.body).toEqual({
      name: 'cat-farm.tar',
      sizeBytes: archive().size,
      manifest: MANIFEST,
      withoutSecrets: true,
    });
  }, 20_000);

  it('lists the secrets to enter again, each with the page that takes it', async () => {
    const user = userEvent.setup();
    const fetch = serve(BACKUP, {
      refusal: { code: 'farm_not_empty', message: 'The farm is not empty (printers: 1)' },
      missingSecrets: [
        { kind: 'printer', id: 'p-1', name: 'Luna' },
        { kind: 'ai_connection', id: 'c-1', name: 'Cat oracle' },
        { kind: 'farm_secret', id: 'github_token', name: null },
        { kind: 'farm_secret', id: 'spoolman_password', name: null },
        { kind: 'farm_secret', id: 'google_client_secret', name: null },
        { kind: 'farm_secret', id: 'google_service_account_key', name: null },
      ],
    });
    open(fetch);
    const list = await screen.findByRole(
      'list',
      { name: 'Secrets to enter again' },
      { timeout: 5000 },
    );
    const services = '/settings?tab=external-services&section=';
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['API key of Luna', '/printers/p-1/settings'],
      ['Key of the AI connection Cat oracle', `${services}ai`],
      ['GitHub token', `${services}github`],
      ['Spoolman password', `${services}spoolman`],
      ['Google client secret', `${services}google`],
      ['Key of the Google service account', `${services}google`],
    ]);
    await user.click(screen.getByRole('button', { name: 'Hide this list' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Secrets to enter again' })).toBeNull(),
    );
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(true);
  });
});
