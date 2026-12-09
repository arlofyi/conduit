// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { OVERLAYS, TASK_DIALOG } from "./useWorkKeys";

/**
 * The Work view's keys stand down while something else has the keyboard. Each case is the
 * markup one of those things really draws, so a renamed class shows up here.
 */
const covered = (html: string) => {
  document.body.innerHTML = html;
  return document.querySelector(OVERLAYS) !== null;
};

afterEach(() => void (document.body.innerHTML = ""));

describe("what takes the keyboard from the Work view", () => {
  it("nothing does on the bare board", () => {
    expect(covered('<div class="agents-root"><div id="task-1" tabindex="0"></div></div>')).toBe(false);
  });

  it("an open task does not: J and K still step through tasks", () => {
    expect(covered(`<div role="dialog"><div ${TASK_DIALOG}=""></div></div>`)).toBe(false);
  });

  it.each([
    ["another dialog of this view (quick add, the shortcut sheet)", '<div role="dialog"><input /></div>'],
    ["a picker", '<div role="listbox"></div>'],
    ["a menu", '<div role="menu"></div>'],
    ["Conduit's command palette", '<div class="dialog-overlay palette-overlay"></div>'],
    ["a Conduit dialog", '<div class="modal-backdrop"></div>'],
    ["a diff under review", '<div class="diff-review-overlay"></div>'],
    ["the welcome", '<div class="welcome"></div>'],
    ["Settings", '<div><button class="settings-nav-item">General</button></div>'],
  ])("%s does", (_what, html) => {
    expect(covered(html)).toBe(true);
  });
});
