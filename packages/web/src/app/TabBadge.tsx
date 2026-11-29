import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useApi } from './api.ts';
import { type BadgeLevel, badgeLevel } from './badgeLevel.ts';
import { useNow } from './clock.ts';
import { printersQuery, visitQuery } from './printers.ts';
import { useSettings } from './settings.ts';
import { drawBadge } from './tabIcon.ts';

const NAME = 'Plastic Barrel';
/** How often the clock is read to see whether a visit's time has come; the event stream is faster. */
const TICK_MS = 10_000;
const ICON_SIZE = 64;

/** What `TabBadge` does to the browser tab's icon; tests hand in a recording one. */
export interface IconPainter {
  /** Shows the barrel with the level's dot; a quiet level shows the original icon. */
  paint(level: BadgeLevel): void;
  /** Puts the original icon back. */
  restore(): void;
}

export const IconPainterContext = createContext<IconPainter | null>(null);

/**
 * The painter for the page's own `<link rel="icon">`: it draws the icon (the barrel) and the dot on a
 * canvas and sets the result as a PNG data URL, which every browser takes, unlike an SVG one. The
 * touch icon and the manifest icons are left alone. It does nothing where there is no icon link or no
 * canvas, and until the barrel has loaded.
 */
export function createIconPainter(doc: Document): IconPainter {
  const link = doc.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link === null) return { paint: () => {}, restore: () => {} };
  const original = { href: link.getAttribute('href'), type: link.getAttribute('type') };
  const set = (name: 'href' | 'type', value: string | null) => {
    if (value === null) link.removeAttribute(name);
    else link.setAttribute(name, value);
  };
  const restore = () => {
    set('href', original.href);
    set('type', original.type);
  };
  const barrel = new Image(ICON_SIZE, ICON_SIZE);
  let loaded = false;
  let wanted: BadgeLevel | null = null;
  const cache = new Map<string, string>();

  function paint(level: BadgeLevel) {
    wanted = level;
    if (level === 'quiet') return restore();
    if (!loaded) return;
    let url = cache.get(level);
    if (url === undefined) {
      const canvas = doc.createElement('canvas');
      canvas.width = ICON_SIZE;
      canvas.height = ICON_SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      ctx.drawImage(barrel, 0, 0, ICON_SIZE, ICON_SIZE);
      drawBadge(ctx, level);
      url = canvas.toDataURL('image/png');
      cache.set(level, url);
    }
    set('type', 'image/png');
    set('href', url);
  }

  barrel.onload = () => {
    loaded = true;
    if (wanted !== null) paint(wanted);
  };
  barrel.src = original.href ?? '/favicon.svg';
  return { paint, restore };
}

/** The tab title: a short word in front of the name for the two urgent levels (spec 2). */
export function tabTitle(level: BadgeLevel, words: { timeToGo: string; trouble: string }): string {
  if (level === 'timeToGo') return `● ${words.timeToGo} · ${NAME}`;
  if (level === 'trouble') return `▲ ${words.trouble} · ${NAME}`;
  return NAME;
}

/**
 * Tells a person in another tab whether to go to the printers: a dot on the tab icon and, when it is
 * urgent, a word in the title. It follows the same printers and visit plan as the farm overview and
 * adds no request of its own. Mount it once, in the signed-in shell, for people with `printers.view`
 * only; it puts the original icon and title back when the setting is off and when it goes away.
 */
export function TabBadge(): null {
  const { t } = useLingui();
  const api = useApi();
  const settings = useSettings().data;
  const printers = useQuery(printersQuery(api)).data;
  const plans = useQuery(visitQuery(api)).data?.locations.map((entry) => entry.plan);
  const now = useNow(TICK_MS);
  const injected = useContext(IconPainterContext);
  const painter = useMemo(() => injected ?? createIconPainter(document), [injected]);
  const [original] = useState(() => document.title);
  // Not before the settings have loaded: a person who turned it off must never see a dot flash.
  const enabled = settings?.effective.tabBadge === 'on';
  const level = enabled ? badgeLevel(printers, plans, now) : 'quiet';
  // Short words for a narrow tab; the context keeps "Пора" apart from the overview's "Пора йти".
  const words = {
    timeToGo: t({ context: 'tab badge', message: 'Time to go' }),
    trouble: t({ context: 'tab badge', message: 'Trouble' }),
  };
  const title = enabled ? tabTitle(level, words) : original;

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (enabled) painter.paint(level);
    else painter.restore();
  }, [painter, enabled, level]);

  useEffect(
    () => () => {
      document.title = original;
      painter.restore();
    },
    [painter, original],
  );
  return null;
}
