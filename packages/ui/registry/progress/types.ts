export interface ProgressProps {
  /** How much is done, from 0 to 1. `null` shows a wave while work runs with no known total. */
  value?: number | null;
  /** The work is done: the bar draws a dot into a check. */
  done?: boolean;
  /** The accessible name of the bar, such as "Upload cover.png". */
  label?: string;
}
