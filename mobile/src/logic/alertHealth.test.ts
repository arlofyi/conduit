import type { AlertHealth } from "../../modules/bg-watch";
import { alertProblem, buzzFor } from "./alertHealth";

const fine: AlertHealth = {
  channels: [
    { kind: "needs", shown: true, sound: true, vibrates: true },
    { kind: "failed", shown: true, sound: true, vibrates: true },
    { kind: "finished", shown: true, sound: true, vibrates: true },
  ],
  ringer: "normal",
  doNotDisturb: false,
};
const having = (kind: string, over: Partial<AlertHealth["channels"][number]>): AlertHealth => ({
  ...fine,
  channels: fine.channels.map((c) => (c.kind === kind ? { ...c, ...over } : c)),
});

describe("why the phone would stay quiet", () => {
  it("nothing_wrong_is_null", () => {
    expect(alertProblem(fine)).toBeNull();
    // on vibrate is a choice, and the phone still tells you
    expect(alertProblem({ ...fine, ringer: "vibrate" })).toBeNull();
    // no module (iPhone) or an older build of it
    expect(alertProblem(null)).toBeNull();
  });

  // Measured on Android 16: under Do Not Disturb an app is told the ringer is silent too, while
  // silent mode alone leaves Do Not Disturb off.
  it("do_not_disturb_is_named_before_the_silence_it_causes", () => {
    const p = alertProblem({ ...fine, ringer: "silent", doNotDisturb: true });
    expect(p).toMatchObject({ title: "Do Not Disturb is on", kind: null });
  });
  it("silent_mode_is_named_before_a_muted_kind", () => {
    const p = alertProblem({ ...having("needs", { shown: false }), ringer: "silent" });
    expect(p).toMatchObject({ title: "Your phone is on silent", kind: null });
  });

  it("do_not_disturb_is_named", () => {
    expect(alertProblem({ ...fine, doNotDisturb: true })).toMatchObject({ title: "Do Not Disturb is on", kind: null });
  });

  it("a_channel_that_is_off_or_muted_is_named_with_its_page", () => {
    expect(alertProblem(having("failed", { shown: false }))).toMatchObject({ title: "“Agent failed” alerts are off", kind: "failed" });
    expect(alertProblem(having("needs", { sound: false, vibrates: false }))).toMatchObject({
      title: "“Agent needs you” alerts are silent",
      kind: "needs",
    });
    // one of the two is enough to be noticed: said, not called a fault
    expect(alertProblem(having("finished", { sound: false }))).toMatchObject({ title: "“Agent finished” alerts only vibrate", kind: "finished" });
    expect(alertProblem(having("finished", { vibrates: false }))).toMatchObject({ title: "“Agent finished” alerts don't vibrate", kind: "finished" });
  });

  it("the_worst_channel_is_named_first", () => {
    const h = having("needs", { vibrates: false });
    h.channels[2] = { kind: "finished", shown: false, sound: true, vibrates: true };
    expect(alertProblem(h)!.kind).toBe("finished");
  });
});

describe("the buzz of an in-app banner", () => {
  it("silent_never_buzzes", () => {
    expect(buzzFor("question", "silent")).toBeNull();
    expect(buzzFor("finished", "silent")).toBeNull();
  });
  it("a_question_buzzes_twice_a_finish_once", () => {
    expect(buzzFor("question", "normal")).toEqual([0, 200, 120, 200]);
    expect(buzzFor("permission", "vibrate")).toEqual([0, 200, 120, 200]);
    expect(buzzFor("failed", "normal")).toEqual([0, 200, 120, 200]);
    expect(buzzFor("finished", "normal")).toEqual([0, 150]);
    expect(buzzFor("stopped", undefined)).toEqual([0, 150]);
  });
});
