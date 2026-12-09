/**
 * Runs what it is given one at a time, in the order given. For two messages whose order
 * is their meaning ("closed" then "opened"): sent side by side, the second can land first.
 * A failure is the sender's to handle; the next still runs.
 */
export function serial(): (work: () => Promise<unknown>) => Promise<void> {
  let last: Promise<void> = Promise.resolve();

  return (work) => {
    last = last.then(work).then(
      () => undefined,
      () => undefined,
    );
    return last;
  };
}
