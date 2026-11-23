/**
 * The scheduler switch of the farm page (scheduler switch spec, section 5). Off is the only mode
 * left (rethink spec 11.4), and with the scheduler off the switch shows nothing (spec 5.5), so it
 * shows nothing until the simple player of stage 5 joins Off as a position.
 */
export function SchedulerSwitch(_props: {
  /** Where the line and the switch stand on a computer: at the right of a header, or at the left. */
  align?: 'end' | 'start';
}): null {
  return null;
}
