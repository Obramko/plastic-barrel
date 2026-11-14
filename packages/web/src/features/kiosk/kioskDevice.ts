/**
 * Whether this browser is a kiosk screen (kiosk design, section 3). It is remembered on the device, so
 * a screen whose session ended shows the connect screen again instead of the password sign-in.
 */
const KEY = 'pb.kiosk';

export function isKioskDevice(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function markKioskDevice(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // Storage can be blocked; the screen then shows the sign-in page after its session ends.
  }
}

export function forgetKioskDevice(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing remembered, nothing to forget.
  }
}
