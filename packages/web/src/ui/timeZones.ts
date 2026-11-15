import { isValidSetting } from '@plastic-barrel/core';
import type { Timezone } from 'countries-and-timezones';
import { useEffect, useState } from 'react';

/** One entry of the time zone list. */
export interface ZoneOption {
  /** What is stored: the current IANA name, or a former one where this browser knows only that. */
  id: string;
  /** The current IANA name as people read it: "America/New York". */
  name: string;
  /** Former and other names of the zone, so a search for an old spelling still finds it. */
  also: string[];
}

/** "America/New York": the IANA name as people read it. */
function readable(zone: string): string {
  return zone.replaceAll('_', ' ');
}

/** A name compared without case and with spaces for underscores. */
function key(name: string): string {
  return readable(name).trim().toLocaleLowerCase('en');
}

let cached: ZoneOption[] | null = null;
/** Every name in the tz data, `Etc/GMT-14` included, by its comparison key. */
let spellings: Map<string, string> | null = null;
let loading: Promise<void> | null = null;

/**
 * Fetches the tz database (`countries-and-timezones`, about 10 kB) the first time a field needs it,
 * so pages that never show a zone field do not carry it. A failed fetch is tried again next time.
 */
export function loadZones(): Promise<void> {
  loading ??= import('countries-and-timezones').then(
    ({ getAllTimezones }) => {
      cached = buildOptions(getAllTimezones({ deprecated: true }));
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/**
 * Whether the zone list is here; asks for it on first use and renders again when it arrives. Until
 * then a field shows the stored zone as stored, and typed names the browser knows are still taken.
 */
export function useZoneList(): boolean {
  const [ready, setReady] = useState(cached !== null);
  useEffect(() => {
    if (ready) return;
    let live = true;
    loadZones().then(
      () => live && setReady(true),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ready]);
  return ready;
}

/**
 * Every place zone this browser can format, under its current IANA name, plus `UTC`; empty until
 * `loadZones` is done. The names come from the tz database through `countries-and-timezones`,
 * because browsers list some zones under names IANA has since replaced.
 */
export function zoneOptions(): ZoneOption[] {
  return cached ?? [];
}

function buildOptions(zones: Record<string, Timezone>): ZoneOption[] {
  spellings = new Map(Object.keys(zones).map((name) => [key(name), name]));
  const aliases = new Map<string, string[]>();
  for (const zone of Object.values(zones)) {
    if (zone.aliasOf) aliases.set(zone.aliasOf, [...(aliases.get(zone.aliasOf) ?? []), zone.name]);
  }
  const options: ZoneOption[] = [
    {
      id: 'UTC',
      name: 'UTC',
      also: (aliases.get('Etc/UTC') ?? []).filter((name) => name !== 'UTC'),
    },
  ];
  const listed = new Set(['UTC', 'Etc/UTC', ...(aliases.get('Etc/UTC') ?? [])]);
  for (const zone of Object.values(zones)) {
    // Etc/GMT+5 and the like stay out of the list; they can still be typed.
    if (zone.aliasOf || zone.name.startsWith('Etc/')) continue;
    const former = aliases.get(zone.name) ?? [];
    // isValidSetting asks this browser whether it can format the zone.
    const id = [zone.name, ...former].find((name) => isValidSetting('timeZone', name));
    if (id === undefined) continue;
    options.push({ id, name: readable(zone.name), also: former });
    for (const name of [zone.name, ...former]) listed.add(name);
  }
  // A zone newer than the package that this browser already knows.
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    if (!listed.has(zone) && isValidSetting('timeZone', zone)) {
      options.push({ id: zone, name: readable(zone), also: [] });
    }
  }
  return options.sort((a, b) =>
    a.id === 'UTC' ? -1 : b.id === 'UTC' ? 1 : a.name.localeCompare(b.name, 'en'),
  );
}

/** The list entry for a stored zone, whether it is stored under its current or a former name. */
export function zoneOption(zone: string): ZoneOption | undefined {
  const wanted = key(zone);
  return zoneOptions().find(
    (option) =>
      key(option.id) === wanted ||
      key(option.name) === wanted ||
      option.also.some((name) => key(name) === wanted),
  );
}

/** How to show a stored zone: its current name when the list knows it. */
export function zoneLabel(zone: string): string {
  return zoneOption(zone)?.name ?? readable(zone);
}

/** The text a search looks in: the current name and every former one. */
export function zoneSearchText(option: ZoneOption): string {
  return [option.name, ...option.also.map(readable)].join(' ');
}

/** The former name of `option` that `input` matches when its current name does not, if any. */
export function matchedFormerName(option: ZoneOption, input: string): string | undefined {
  const wanted = key(input);
  if (wanted === '' || key(option.name).includes(wanted)) return undefined;
  const former = option.also.find((name) => key(name).includes(wanted));
  return former === undefined ? undefined : readable(former);
}

/**
 * The zone to store for typed text, or null when this browser knows no such zone. A full name or a
 * unique place name ("calcutta") picks the list entry; any other name the browser accepts is kept.
 */
export function resolveZone(text: string): string | null {
  const wanted = key(text);
  if (wanted === '') return null;
  const exact = zoneOption(text);
  if (exact !== undefined) return exact.id;
  const byPlace = zoneOptions().filter((option) =>
    [option.name, ...option.also].some(
      (name) => key(name.slice(name.lastIndexOf('/') + 1)) === wanted,
    ),
  );
  if (byPlace.length === 1) return byPlace[0]?.id ?? null;
  // Any other zone the browser knows, spelled as the tz data spells it.
  const typed = spellings?.get(wanted) ?? text.trim();
  return isValidSetting('timeZone', typed) ? typed : null;
}
