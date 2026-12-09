/**
 * How long a toast stays. One that offers something to press stays longer: four seconds is
 * enough to read a line, not to read it and reach a button. Pure.
 */
export const TOAST_MS = 4000;
export const TOAST_WITH_ACTION_MS = 9000;

export function toastLifeMs(hasAction: boolean): number {
  return hasAction ? TOAST_WITH_ACTION_MS : TOAST_MS;
}
