import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  await t?.close();
});

const PUBLIC = new Set([
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  // Sign-in with Google (Google spec 5.2): the page asks which ways it offers, and the browser goes
  // to Google and back before anyone is signed in.
  'GET /api/auth/providers',
  'GET /api/auth/google/start',
  'GET /api/auth/google/callback',
  // Signing in with a passkey instead of a password (accounts spec 5.3).
  'POST /api/auth/passkey/options',
  'POST /api/auth/passkey',
  // Someone who forgot their password holds a one-time link instead (accounts spec 4.1).
  'POST /api/auth/password-reset/check',
  'POST /api/auth/password-reset',
  'GET /api/health',
  'GET /api/openapi.json',
  'GET /api/settings/language',
  'POST /api/kiosk/pairings',
  'POST /api/kiosk/pairings/claim',
  'POST /api/kiosk/redeem',
  // A restore replaces the farm's users and sign-ins, so the page that sent the archive reads how it
  // went without one; it answers only the state and its time (backup and restore design, 6.4).
  'GET /api/backup/restore/outcome',
  // Fluidd, Mobileraker and other apps watch a camera by the key in the URL, which is the permission
  // (cameras in other apps spec, section 3).
  'GET /api/camera-feeds/:key/stream',
  'GET /api/camera-feeds/:key/snapshot',
  // AI clients bring a token of their own, which opens nothing else; the route checks it itself, and
  // no session or API token counts there (MCP design, "Protocol").
  'POST /mcp',
  'GET /mcp',
  'DELETE /mcp',
  // Where such a client learns how to sign in, and trades a one-time code for its tokens.
  'GET /.well-known/oauth-protected-resource',
  'GET /.well-known/oauth-protected-resource/mcp',
  'GET /.well-known/oauth-authorization-server',
  'POST /oauth/token',
]);

/**
 * Routes a slicer calls with its endpoint's key instead of a session or a token: the OctoPrint ones
 * (M2b spec 2.6), the Moonraker ones (slicer Moonraker API design) and the farm's own ones that the
 * OrcaSlicer plugin uses (OrcaSlicer plugin design, "The routes under the address").
 */
const SLICER_KEY = new Set([
  'GET /slicer/:segment/api/version',
  'POST /slicer/:segment/api/files/local',
  'GET /slicer/:segment/server/info',
  'GET /slicer/:segment/server/files/roots',
  'POST /slicer/:segment/server/files/upload',
  'POST /slicer/:segment/printer/print/start',
  'GET /slicer/:segment/farm/info',
  'POST /slicer/:segment/farm/sessions',
  'GET /slicer/:segment/farm/sessions/:id',
  'PATCH /slicer/:segment/farm/sessions/:id',
  'POST /slicer/:segment/farm/sessions/:id/finish',
  'POST /slicer/:segment/farm/plate-links/lookup',
  'POST /slicer/:segment/farm/plate-versions/:id/project/sessions',
  'POST /slicer/:segment/farm/uploads/:id/project/sessions',
]);

describe('route table', () => {
  it('requires authentication on every non-public route', async () => {
    const routes = t.app.routeTable.filter((route) => route.method !== 'HEAD');
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      const key = `${route.method} ${route.url}`;
      if (PUBLIC.has(key)) {
        expect(route.permission, key).toBeNull();
        continue;
      }
      if (SLICER_KEY.has(key)) {
        expect(route.permission, key).toBeNull();
        const url = route.url
          .replace(':segment', 'no-such-endpoint')
          .replace(':id', '00000000-0000-4000-8000-000000000000');
        const response = await t.app.inject({ method: route.method as 'GET', url, payload: {} });
        expect(response.statusCode, key).toBe(403);
        continue;
      }
      expect(route.permission, key).not.toBeNull();
      const url = route.url
        .replace(':id', '00000000-0000-4000-8000-000000000000')
        .replace(':name', 'cats');
      const response = await t.app.inject({ method: route.method as 'GET', url, payload: {} });
      expect(response.statusCode, key).toBe(401);
    }
  });

  it('does not let an Upgrade header bypass authentication', async () => {
    const routes = t.app.routeTable.filter(
      (route) => route.method !== 'HEAD' && route.permission !== null,
    );
    for (const route of routes) {
      const url = route.url
        .replace(':id', '00000000-0000-4000-8000-000000000000')
        .replace(':name', 'cats');
      for (const headers of [
        { upgrade: 'websocket' },
        { upgrade: 'websocket', connection: 'Upgrade' },
      ]) {
        const response = await t.app.inject({
          method: route.method as 'GET',
          url,
          payload: {},
          headers,
        });
        expect(response.statusCode, `${route.method} ${route.url} ${JSON.stringify(headers)}`).toBe(
          401,
        );
      }
    }
  });

  it('lets a kiosk screen reach exactly the routes a screen at the printers needs', () => {
    const kiosk = t.app.routeTable
      .filter((route) => route.kiosk && route.method !== 'HEAD')
      .map((route) => `${route.method} ${route.url}`)
      .sort();
    expect(kiosk).toEqual(
      [
        'GET /api/events',
        'GET /api/settings',
        'GET /api/printers',
        'GET /api/printers/:id',
        'GET /api/printers/:id/temperatures',
        'GET /api/printers/:id/cameras/:name/snapshot',
        // The picture of the bed beside a held start, as the camera's own.
        'GET /api/printers/:id/bed-check/picture',
        'GET /api/printers/:id/cameras/:name/stream',
        'GET /api/images/:id',
        'GET /api/places',
        'GET /api/locations',
        'GET /api/printer-models',
        'GET /api/printer-profiles',
        'GET /api/visit',
        'GET /api/hold',
        'GET /api/print-blocks',
        'GET /api/presence',
        'GET /api/presence/breaks',
        'GET /api/scheduler/decisions',
        // What each printer in auto takes next, for the tiles' "Next" on a screen at the printers.
        'GET /api/scheduler/next',
        // The mode and who set it; switching it is never a kiosk's (scheduler switch spec 4.2).
        'GET /api/scheduler/mode',
        'GET /api/print-runs',
        'GET /api/named-colours',
        // "Explain" beside a stopped printer in "Needs you": Klipper's message, which the screen has
        // already, what to check, and only the names of printers the screen shows.
        'GET /api/printers/:id/log/:entryId/explanation',
        'GET /api/printers/:id/lights',
        'GET /api/notifications',
        'GET /api/notifications/unread-count',
        'POST /api/notifications/read',
        'POST /api/printers/plate-cleared',
        'POST /api/printers/needs-check/clear',
        'PUT /api/printers/:id/mode',
        'POST /api/printers/:id/start-confirmation',
        'POST /api/printers/:id/spool-replaced',
        // "No" to "Spool replaced?" (spec 4.5.16), the other answer beside "Spool replaced".
        'POST /api/printers/:id/spool-kept',
        'POST /api/printers/:id/heaters-off',
        'POST /api/printers/:id/emergency-stop',
        // Printer control and maintenance (printer control spec 10.4): never the macros.
        'GET /api/printers/:id/control',
        'POST /api/printers/:id/pause',
        'POST /api/printers/:id/resume',
        'POST /api/printers/:id/cancel-print',
        // Excluding one object of a print on a picture of the bed, beside cancelling the whole print.
        'GET /api/printers/:id/print-objects',
        'POST /api/printers/:id/exclude-object',
        'PUT /api/printers/:id/heaters/:heater',
        'PUT /api/printers/:id/fans/:fan',
        'POST /api/printers/:id/cool-down',
        'POST /api/printers/:id/home',
        'POST /api/printers/:id/move',
        'POST /api/printers/:id/motors-off',
        'POST /api/printers/:id/babystep',
        'POST /api/printers/:id/maintenance/:action',
        'POST /api/printers/:id/save-config',
        // The plate pictures and the "receiving file" bar of the tiles; a file itself never.
        'GET /api/printers/:id/gcode-files/thumbnail',
        'GET /api/printers/receiving',
        // The filament card: whether the farm has a Spoolman, and the runout advice.
        'GET /api/external-services',
        'GET /api/visits/forecast',
        // The names of archived printers in the notifications.
        'GET /api/archive/printers',
        // Why the parts of a print the screen shows were rejected; the list itself is read only.
        'GET /api/reject-reasons',
        'PUT /api/print-runs/:id/reject-reason',
        // The spool picker: choosing the spool on a printer, or saying it is empty or untracked.
        'GET /api/spools',
        'GET /api/spoolman/filaments',
        'GET /api/filament-profiles',
        // The names of the effects in the spool labels, read only.
        'GET /api/filament-effects',
        'POST /api/spoolman/refresh',
        'PUT /api/printers/:id/filament',
        'PUT /api/printers/:id/loaded',
        // The guided filament change, led from the printer's page on the screen.
        'POST /api/printers/:id/filament-change',
        'GET /api/printers/:id/filament-change/suggestion',
        'POST /api/printers/:id/filament-change/press',
        'PUT /api/printers/:id/filament-change/spool',
        'POST /api/printers/:id/filament-change/finish',
        'DELETE /api/printers/:id/filament-change',
        // The spool for the slot a paused print changes to; resuming stays the print's own route.
        'POST /api/print-runs/:id/next-spool',
        // The light of a camera the screen shows; setting a light by hand stays closed.
        'POST /api/camera-leases',
        'PUT /api/camera-leases/:id',
        'DELETE /api/camera-leases/:id',
      ].sort(),
    );
  });
});
