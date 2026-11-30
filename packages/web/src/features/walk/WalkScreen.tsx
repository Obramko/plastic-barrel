import { Close, Maximize, Minimize, PauseOutline, PlayOutline } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { DEFAULT_SETTINGS } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { ConnectionBanner } from '../../app/ConnectionBanner.tsx';
import { useNow } from '../../app/clock.ts';
import { useDevice } from '../../app/device.ts';
import { isForbidden, placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { useWatchPrinters } from '../../app/watch.ts';
import { Button } from '../../ui/Button.tsx';
import { around, successor, walkList } from '../farm/farmOrder.ts';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { placeLine } from '../farm/position.ts';
import { useFilterFacts } from '../farm/useFilterFacts.ts';
import { shownCameras } from '../printer/Cameras.tsx';
import { PersonWatchContext, usePersonWatch } from '../printer/useCameraLight.ts';
import { Countdown } from './Countdown.tsx';
import { NeighbourLight } from './NeighbourLight.tsx';
import { Slide } from './Slide.tsx';
import { useSlideshow } from './useSlideshow.ts';
import { useSwipe } from './useSwipe.ts';
import type { WalkMoves } from './WalkButtons.tsx';
import type { WalkScreenSearch } from './walkSearch.ts';

/** Where the arrow keys already mean something; the screen leaves them alone there. */
const ARROW_KEY_OWNERS =
  'input, textarea, select, [role="radiogroup"], [role="slider"], [role="dialog"]';

/** What restarts the slideshow's countdown. */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;

/** Where Esc already means something. */
const ESCAPE_OWNERS = '[role="dialog"]';

/**
 * The browser's full screen for the whole page, so dialogs show in it too. It is offered only where
 * the browser has it; the screen already fills the window, so it needs no overlay (spec 12.19).
 */
function useWholePageFullScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const follow = () => setOn((document.fullscreenElement ?? null) !== null);
    document.addEventListener('fullscreenchange', follow);
    return () => {
      document.removeEventListener('fullscreenchange', follow);
      if ((document.fullscreenElement ?? null) !== null) void document.exitFullscreen();
    };
  }, []);
  return {
    available: document.fullscreenEnabled === true,
    on,
    toggle() {
      if (on) void document.exitFullscreen();
      // A refusal leaves the screen as it is.
      else document.documentElement.requestFullscreen().catch(() => {});
    },
  };
}

/** Which printer is on screen, following the list as it changes (spec 3). */
function useCurrentPrinter(
  asked: string | undefined,
  ids: readonly string[],
  loaded: boolean,
): string | null {
  const navigate = useNavigate({ from: '/walk' });
  const shown = useRef<string | null>(null);
  const lastIds = useRef<readonly string[]>([]);
  const left = shown.current ?? asked ?? '';
  const current = !loaded
    ? null
    : asked !== undefined && ids.includes(asked)
      ? asked
      : shown.current !== null && ids.includes(shown.current)
        ? shown.current
        : successor(lastIds.current, ids, left);

  const idsKey = ids.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `idsKey` stands for `ids`, a new array each render.
  useEffect(() => {
    if (!loaded) return;
    shown.current = current;
    lastIds.current = ids;
    if (current !== null && current !== asked) {
      void navigate({
        search: (previous: WalkScreenSearch) => ({ ...previous, printer: current }),
        replace: true,
      });
    }
  }, [loaded, current, asked, idsKey, navigate]);
  return current;
}

/** The printers around the one on screen that are lit ahead of time, each once, with its first camera. */
function litNeighbours(list: readonly PrinterView[], id: string | null, count: number) {
  if (id === null || count === 0) return [];
  const { before, after } = around(list, id, count);
  const neighbours = new Map([...before, ...after].map((printer) => [printer.id, printer]));
  return [...neighbours.values()].flatMap((printer) => {
    const camera = shownCameras(printer).shown[0];
    return printer.state === 'offline' || camera === undefined
      ? []
      : [{ printerId: printer.id, camera: camera.name }];
  });
}

/**
 * The farm one printer at a time, on a full screen (walk-through spec). Everything walks one list:
 * the dashboard's order, narrowed by the context in the address.
 */
export function WalkScreen({ search }: { search: WalkScreenSearch }) {
  const { t } = useLingui();
  const navigate = useNavigate({ from: '/walk' });
  const api = useApi();
  const device = useDevice();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  const printers = useQuery({ ...printersQuery(api), enabled: canView });
  useWatchPrinters({ shown: 'all' });
  const placesAnswer = useQuery({ ...placesQuery(api), enabled: canView });
  const places = placesAnswer.data ?? [];
  const settings = useSettings().data?.effective ?? DEFAULT_SETTINGS;
  const fullScreen = useWholePageFullScreen();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const person = usePersonWatch();

  const { printer: _printer, back, ...context } = search;
  const facts = useFilterFacts(useNow(), context.model !== undefined);
  const list = walkList(printers.data ?? [], places, context, facts);
  const ids = list.map((printer) => printer.id);
  const loaded = printers.data !== undefined && !placesAnswer.isPending;
  const currentId = useCurrentPrinter(search.printer, ids, loaded);
  const printer = list.find((candidate) => candidate.id === currentId);
  const { before, after } =
    currentId === null ? { before: [], after: [] } : around(list, currentId, 1);

  const [playing, setPlaying] = useState(false);
  // A question open on the slide holds the show, or it would close when the slide moves on.
  const [asking, setAsking] = useState(false);

  function moveTo(target: PrinterView | undefined) {
    if (target === undefined) return;
    void navigate({
      search: (previous: WalkScreenSearch) => ({ ...previous, printer: target.id }),
      replace: true,
    });
  }
  function close() {
    if (back === undefined) void navigate({ to: '/', search: context });
    else
      void navigate({ to: '/printers/$printerId', params: { printerId: back }, search: context });
  }
  const slideshow = useSlideshow({
    playing: playing && !asking,
    intervalS: settings.walkIntervalS,
    onNext: () => moveTo(after[0]),
  });
  const { restart } = slideshow;
  const goPrevious = () => {
    moveTo(before[0]);
    restart();
  };
  const goNext = () => {
    moveTo(after[0]);
    restart();
  };

  // Any press, swipe or key gives the person a full interval; it does not stop the show.
  useEffect(() => {
    if (!playing) return;
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, restart, { passive: true });
    return () => {
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, restart);
    };
  }, [playing, restart]);

  const keys = useRef({ goPrevious, goNext, close });
  keys.current = { goPrevious, goNext, close };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.shiftKey) return;
      // An open dialog owns the keys, wherever the focus is: the walk does not move behind it.
      if (document.querySelector(ESCAPE_OWNERS) !== null) return;
      const owners = event.key === 'Escape' ? ESCAPE_OWNERS : ARROW_KEY_OWNERS;
      if (event.target instanceof Element && event.target.closest(owners) !== null) return;
      if (event.key === 'ArrowLeft') keys.current.goPrevious();
      else if (event.key === 'ArrowRight') keys.current.goNext();
      else if (event.key === 'Escape') keys.current.close();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useSwipe(body, { onNext: goNext, onPrevious: goPrevious });

  const previous = before[0];
  const next = after[0];
  const moves: WalkMoves | null =
    previous === undefined || next === undefined
      ? null
      : { previous, next, onPrevious: goPrevious, onNext: goNext };
  const position = device === 'phone' ? settings.walkButtonsPhone : settings.walkButtonsComputer;

  const title = t({ context: 'walk-through button', message: 'Walk-through' });
  const count = list.length;
  const index = ids.indexOf(currentId ?? '') + 1;
  const where =
    printer === undefined
      ? null
      : printer.place === null
        ? t`Unplaced`
        : placeLine(printer.place, places);
  const phone = device === 'phone';
  const blocked = !canView || isForbidden(printers.error);

  return (
    <PersonWatchContext value={person}>
      <main
        id="main"
        tabIndex={-1}
        aria-label={title}
        className="fixed inset-0 flex flex-col bg-ground outline-none"
      >
        {slideshow.startedAt !== null && (
          <Countdown startedAt={slideshow.startedAt} durationMs={slideshow.durationMs} />
        )}
        <header
          className={`flex shrink-0 items-center gap-4 bg-chrome shadow-[inset_0_-1px_0_var(--color-rule)] ${phone ? 'h-14 px-4' : 'h-16 px-6'}`}
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className={`m-0 truncate font-semibold ${phone ? 'text-label' : 'text-heading'}`}>
              {printer?.name ?? title}
            </h1>
            {printer !== undefined && (
              <p className="m-0 truncate text-meta text-muted">
                {where} · {t`${index} of ${count}`}
              </p>
            )}
          </div>
          {printer !== undefined &&
            (phone ? (
              <Button
                variant="plain"
                size="icon"
                onPress={() => setPlaying(!playing)}
                aria-label={playing ? t`Pause the slideshow` : t`Start the slideshow`}
              >
                {playing ? (
                  <PauseOutline size={20} aria-hidden="true" />
                ) : (
                  <PlayOutline size={20} aria-hidden="true" />
                )}
              </Button>
            ) : (
              <Button variant="plain" onPress={() => setPlaying(!playing)}>
                {playing ? (
                  <PauseOutline size={16} aria-hidden="true" />
                ) : (
                  <PlayOutline size={16} aria-hidden="true" />
                )}
                {playing ? t({ context: 'slideshow', message: 'Pause' }) : t`Play`}
              </Button>
            ))}
          {!phone && fullScreen.available && (
            <Button variant="quiet" onPress={fullScreen.toggle}>
              {fullScreen.on ? (
                <Minimize size={16} aria-hidden="true" />
              ) : (
                <Maximize size={16} aria-hidden="true" />
              )}
              {fullScreen.on ? <Trans>Exit full screen</Trans> : <Trans>Full screen</Trans>}
            </Button>
          )}
          {phone ? (
            <Button variant="plain" size="icon" onPress={close} aria-label={t`Close`}>
              <Close size={20} aria-hidden="true" />
            </Button>
          ) : (
            <Button variant="plain" onPress={close}>
              <Close size={16} aria-hidden="true" />
              <Trans>Close</Trans>
            </Button>
          )}
        </header>
        <ConnectionBanner />
        {blocked ? (
          <div className="p-4 desk:p-6">
            <NoPrinterAccess />
          </div>
        ) : printer !== undefined ? (
          <Slide
            printer={printer}
            device={device}
            position={position}
            moves={moves}
            search={context}
            bodyRef={setBody}
            onCameraChange={restart}
            onAsking={setAsking}
          />
        ) : (
          <div className="p-4 desk:p-6">
            {printers.isError && printers.data === undefined ? (
              <p role="alert" className="m-0 text-muted">
                <Trans>Could not load the printers.</Trans>
              </p>
            ) : (
              <p role="status" className="m-0 text-muted">
                {loaded ? <Trans>No printers to show</Trans> : <Trans>Loading the printers…</Trans>}
              </p>
            )}
          </div>
        )}
        {litNeighbours(list, currentId, settings.walkLightAhead).map(({ printerId, camera }) => (
          <NeighbourLight key={printerId} printerId={printerId} camera={camera} />
        ))}
      </main>
    </PersonWatchContext>
  );
}
