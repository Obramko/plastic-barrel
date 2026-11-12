/**
 * A time of day as people type it on a phone, whose number keys often have no colon: "18:30",
 * "18.30", "18 30", "18-30", "18,30", "1830", "830", or an hour alone ("18"). Gives the 24-hour
 * "HH:MM" the schedule keeps, or null when the text is no time of day. Minutes after a separator take
 * two digits, so "8.5" is refused rather than read as 08:05 or as half past.
 */
export function readClockTime(text: string): string | null {
  const trimmed = text.trim();
  const parts =
    /^(\d{1,2})[:.,\s-](\d{2})$/.exec(trimmed) ??
    /^(\d{1,2})(\d{2})$/.exec(trimmed) ??
    /^(\d{1,2})()$/.exec(trimmed);
  if (parts === null) return null;
  const hours = Number(parts[1]);
  const minutes = parts[2] === '' ? 0 : Number(parts[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
