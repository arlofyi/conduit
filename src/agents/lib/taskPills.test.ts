// @vitest-environment happy-dom
// Rooms runs its whole suite in happy-dom; Conduit's default is node, so the tests that
// touch the DOM or localStorage say so themselves.
import { describe, expect, it } from "vitest";
import { addTaskPills } from "./taskPills";

const tasks = new Map([[12, "task_a"]]);

describe("addTaskPills", () => {
  it("turns the key of a task that exists into a pill that names it", () => {
    expect(addTaskPills("<p>See T-12 first.</p>", tasks)).toBe(
      '<p>See <span class="task-ref" data-task="task_a">T-12</span> first.</p>',
    );
  });

  it("leaves a key with no task behind it as it was written", () => {
    expect(addTaskPills("<p>T-99 is gone.</p>", tasks)).toBe("<p>T-99 is gone.</p>");
  });

  it("does not mark a key inside code, or one that is part of a longer word", () => {
    expect(addTaskPills("<p><code>T-12</code> and SET-12</p>", tasks)).toBe("<p><code>T-12</code> and SET-12</p>");
  });
});
