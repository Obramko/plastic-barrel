import { useLingui } from '@lingui/react/macro';

const BYTE_UNITS = [
  ['terabyte', 1e12],
  ['gigabyte', 1e9],
  ['megabyte', 1e6],
  ['kilobyte', 1e3],
] as const;

/** Sizes and amounts of data in the reader's language, such as "6.2 GB" or "812 byte". */
export function useBytes(): (bytes: number) => string {
  const { i18n } = useLingui();
  return (bytes) => {
    const [unit, size] = BYTE_UNITS.find(([, size]) => bytes >= size) ?? ['byte', 1];
    return i18n.number(bytes / size, { style: 'unit', unit, maximumFractionDigits: 1 });
  };
}

/** A span such as "2 days 3 hours" or "14 minutes", in the reader's language. */
export function useDuration(): (seconds: number) => string {
  const { i18n } = useLingui();
  return (seconds) => {
    const unit = (value: number, name: 'day' | 'hour' | 'minute') =>
      i18n.number(value, { style: 'unit', unit: name, unitDisplay: 'short' });
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return `${unit(days, 'day')} ${unit(hours, 'hour')}`;
    if (hours > 0) return `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
    return unit(minutes, 'minute');
  };
}
