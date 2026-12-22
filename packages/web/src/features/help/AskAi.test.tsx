import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import type { QuestionUses } from '../../app/questions.ts';
import { me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ExplainStop, useExplainableStop } from '../stops/ExplainStop.tsx';
import { AskAi } from './AskAi.tsx';
import type { QuestionAnswer } from './queries.ts';

const LUNA = '00000000-0000-4000-8000-000000000021';
const ON: QuestionUses = { farm: 'Whisker mini', docs: null, photos: false };
const asker = (over: Partial<Me> = {}): Me =>
  me({ permissions: ['printers.view', 'questions.ask'], ...over });
const plain = (text: string): QuestionAnswer['answerParts'] => [
  { kind: 'paragraph', spans: [{ text, bold: false, path: null }] },
];
const answered: QuestionAnswer = {
  outcome: 'answered',
  answer: 'Luna stopped at 14:05.',
  answerParts: plain('Luna stopped at 14:05.'),
  advice: 'Look at the hotend cable.',
  adviceParts: plain('Look at the hotend cable.'),
  cameras: [],
  pages: [],
  retryAt: null,
  reason: null,
};
const camera: PrinterView['cameras'][number] = {
  name: 'Basket',
  enabled: true,
  service: null,
  streamFormat: 'mjpeg',
  streamUrl: 'http://luna.test/stream',
  snapshotUrl: 'http://luna.test/snapshot',
  rotation: 90,
  flipHorizontal: false,
  flipVertical: false,
  aspectRatio: null,
};
const luna = (message: string | null = null): PrinterView => ({
  ...printer({ id: LUNA, name: 'Luna' }),
  cameras: [camera],
  hiddenCameras: [],
  warnings:
    message === null
      ? []
      : [
          {
            id: 'stop-1',
            condition: 'klipper_shutdown',
            subject: null,
            severity: 'critical',
            message,
            value: null,
            raisedAt: TEST_NOW.toISOString(),
          },
        ],
});

function farm(options: { uses?: QuestionUses; who?: Me } = {}) {
  const asked: { question: string; subject?: unknown; photo?: string }[] = [];
  const seen: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    seen.push(`${request.method} ${pathname}`);
    if (pathname === '/api/auth/me') return Response.json(options.who ?? asker());
    if (pathname !== '/api/questions') return Response.json({}, { status: 404 });
    if (request.method === 'GET') return Response.json(options.uses ?? ON);
    asked.push(await request.json());
    return Response.json(answered);
  };
  return { fetch, asked, seen };
}
const clock = () => new FakeClock(TEST_NOW);
const about = (view: PrinterView) => (
  <AskAi subject={{ type: 'printer', id: LUNA }} title="About Luna" printer={view} />
);
async function open() {
  await userEvent.click(await screen.findByRole('button', { name: 'Ask AI: About Luna' }));
  await screen.findByRole('textbox');
  return screen.getByRole('dialog', { name: 'About Luna' });
}
const field = () => screen.getByRole('textbox', { name: 'Ask about this printer' });

describe('Ask AI', () => {
  it.each([
    ['the farm’s questions are off', { uses: { farm: null, docs: 'Docs', photos: false } }],
    ['the person may not ask', { who: me() }],
    ['it is a kiosk', { who: asker({ kiosk: {} as NonNullable<Me['kiosk']> }) }],
  ])('is absent while %s', async (_why, options) => {
    const { fetch, seen } = farm(options);
    renderInApp(
      <>
        <p>The page</p>
        {about(luna())}
      </>,
      { fetch, clock: clock() },
    );
    await screen.findByText('The page');
    await waitFor(() => expect(seen).toContain('GET /api/auth/me'));
    if ('uses' in options) await waitFor(() => expect(seen).toContain('GET /api/questions'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('sends the printer with the question, after it is asked, and sets the advice apart', async () => {
    const { fetch, asked } = farm();
    renderInApp(about(luna('Unhandled exception during run')), { fetch, clock: clock() });
    const dialog = await open();
    expect(asked).toEqual([]);
    expect(within(dialog).getByText('Unhandled exception during run')).toBeInTheDocument();
    expect(within(dialog).getByText('Questions go to Whisker mini.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Add photo' })).not.toBeInTheDocument();
    await userEvent.type(field(), 'why?{Enter}');
    expect(await screen.findByText('Luna stopped at 14:05.')).toBeInTheDocument();
    expect(asked).toEqual([{ question: 'why?', subject: { type: 'printer', id: LUNA } }]);
    expect(screen.getByText('General advice from the AI. It may be wrong.')).toBeInTheDocument();
    expect(screen.getByText('Look at the hotend cable.')).toBeInTheDocument();
  });
});

describe('a photo with a question', () => {
  let drawn: { width: number; height: number }[] = [];
  beforeEach(() => {
    drawn = [];
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      if (blob.type === 'image/webp') throw new Error('broken');
      return { width: 4000, height: 2000, close: () => {} };
    });
    const context = { translate() {}, rotate() {}, scale() {}, drawImage() {} };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      drawn.push({ width: this.width, height: this.height });
      return 'data:image/jpeg;base64,/9j/cat';
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const photos = { ...ON, photos: true };
  const pick = async (type: string) => {
    const input = document.querySelector<HTMLInputElement>('input[type=file]');
    if (input === null) throw new Error('No file field');
    await userEvent.upload(input, new File(['x'], 'cat', { type }));
  };

  it('is made small, goes once and stays out of the next question', async () => {
    const { fetch, asked } = farm({ uses: photos });
    renderInApp(about(luna()), { fetch, clock: clock() });
    await open();
    await pick('image/png');
    expect(await screen.findByAltText('Attached to the question')).toBeInTheDocument();
    expect(drawn).toEqual([{ width: 1568, height: 784 }]);
    expect(asked).toEqual([]);
    await userEvent.type(field(), 'why the gaps?{Enter}');
    expect(await screen.findByText(/why the gaps\? \(with a photo\)/)).toBeInTheDocument();
    await screen.findByText('Luna stopped at 14:05.');
    expect(screen.queryByAltText('Attached to the question')).not.toBeInTheDocument();
    await userEvent.type(field(), 'sure?{Enter}');
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[0]?.photo).toBe('/9j/cat');
    expect(asked[1]).not.toHaveProperty('photo');
  });

  it('that is not ready yet holds the question, so it does not go without it', async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    vi.stubGlobal('createImageBitmap', () => promise);
    const { fetch, asked } = farm({ uses: photos });
    renderInApp(about(luna()), { fetch, clock: clock() });
    await open();
    await pick('image/png');
    await userEvent.type(field(), 'why the gaps?{Enter}');
    expect(field()).toHaveValue('why the gaps?');
    resolve({ width: 400, height: 200, close: () => {} });
    await screen.findByAltText('Attached to the question');
    expect(asked).toEqual([]);
    await userEvent.type(field(), '{Enter}');
    await waitFor(() => expect(asked[0]?.photo).toBe('/9j/cat'));
  });

  it('can be removed, and says when a file is no picture', async () => {
    const { fetch } = farm({ uses: photos });
    renderInApp(about(luna()), { fetch, clock: clock() });
    await open();
    await pick('image/webp');
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a PNG, JPEG or WebP picture.');
    await pick('image/jpeg');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the photo' }));
    expect(screen.queryByAltText('Attached to the question')).not.toBeInTheDocument();
  });

  it('from the camera is shown first, and goes only after the person attached it', async () => {
    const asksCamera = vi.fn(
      async () => new Response(new Blob(['x'], { type: 'image/jpeg' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', asksCamera);
    const { fetch, asked } = farm({ uses: photos });
    renderInApp(about(luna()), { fetch, clock: clock() });
    await open();
    expect(asksCamera).not.toHaveBeenCalled();

    const look = () => userEvent.click(screen.getByRole('button', { name: /^Picture from/ }));
    await look();
    expect(await screen.findByAltText('What the camera sees now')).toBeInTheDocument();
    expect(asksCamera).toHaveBeenCalledWith(
      `/api/printers/${LUNA}/cameras/Basket/snapshot`,
      expect.anything(),
    );
    // Turned as the app shows the camera.
    expect(drawn).toEqual([{ width: 784, height: 1568 }]);
    expect(screen.getByText(/it goes to Whisker mini with your question/)).toBeInTheDocument();

    // A picture that was only looked at does not go.
    await userEvent.type(field(), 'why?{Enter}');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).not.toHaveProperty('photo');
    await screen.findByText('Luna stopped at 14:05.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByAltText('What the camera sees now')).not.toBeInTheDocument();

    await look();
    await userEvent.click(await screen.findByRole('button', { name: 'Attach this picture' }));
    await userEvent.type(field(), 'and now?{Enter}');
    await waitFor(() => expect(asked[1]?.photo).toBe('/9j/cat'));
  });

  it('says when the camera gives no picture', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 502 }));
    const { fetch } = farm({ uses: photos });
    renderInApp(about(luna()), { fetch, clock: clock() });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Picture from the camera' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The camera gave no picture.');
  });
});

function Stop({ view }: { view: PrinterView }) {
  const stop = useExplainableStop(view);
  return stop === null ? <p>No text</p> : <ExplainStop subject={stop} printerName="Luna" />;
}

describe('a stop the farm does not know', () => {
  const press = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Explain why Luna stopped' }));
    return screen.findByRole('dialog', { name: 'Why Luna stopped' });
  };

  it('is asked about on the press, once for a stop, with Klipper’s message beside it', async () => {
    const { fetch, asked } = farm();
    renderInApp(<Stop view={luna('Unhandled exception during run')} />, { fetch, clock: clock() });
    await screen.findByRole('button', { name: 'Explain why Luna stopped' });
    expect(asked).toEqual([]);
    await press();
    expect(await screen.findByText('Look at the hotend cable.')).toBeInTheDocument();
    expect(asked).toEqual([
      {
        question: 'Why did this printer stop, and what should I check?',
        subject: { type: 'printer', id: LUNA },
      },
    ]);
    expect(screen.getByText('Unhandled exception during run')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await press();
    expect(await screen.findByText('Look at the hotend cable.')).toBeInTheDocument();
    expect(asked).toHaveLength(1);
  });

  it('has no Explain for someone who may not ask', async () => {
    const { fetch } = farm({ who: me() });
    renderInApp(<Stop view={luna('Unhandled exception during run')} />, { fetch, clock: clock() });
    expect(await screen.findByText('No text')).toBeInTheDocument();
  });

  it('asks nothing about a stop the farm knows until the person does', async () => {
    const { fetch, asked, seen } = farm();
    const known = "Lost communication with MCU 'mcu'";
    renderInApp(<Stop view={luna(known)} />, { fetch, clock: clock() });
    await press();
    await waitFor(() => expect(seen).toContain(`GET /api/printers/${LUNA}/log/stop-1/explanation`));
    expect(asked).toEqual([]);
  });
});
