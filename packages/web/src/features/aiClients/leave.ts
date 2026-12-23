/** Leaves the app for another site; Back does not return to a page whose answer is used up. */
export function leaveFor(href: string): void {
  location.replace(href);
}
