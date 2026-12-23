/** Whether the computer is a Mac, whose shortcuts go by Cmd and not Ctrl. */
export function isMac(): boolean {
  return /Mac/iu.test(navigator.platform);
}

/**
 * Whether a key press is Ctrl+K, or Cmd+K on a Mac. On a layout without Latin letters the key counts
 * by its place on the keyboard: with a Ukrainian layout on, K types "л".
 */
export function isSearchShortcut(event: KeyboardEvent): boolean {
  const held = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!held || event.shiftKey || event.altKey) return false;
  return /^[a-z]$/iu.test(event.key) ? event.key.toLowerCase() === 'k' : event.code === 'KeyK';
}
