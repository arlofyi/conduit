// @vitest-environment happy-dom
// Rooms runs its whole suite in happy-dom; Conduit's default is node, so the tests that
// touch the DOM or localStorage say so themselves.
import { beforeEach, describe, expect, it } from "vitest";
import { conversationOpened, replyArrived } from "./unread";

/** The marks as they are kept, which is what the next start of the app reads. */
const kept = (): string[] => JSON.parse(localStorage.getItem("rooms.unread") ?? "[]") as string[];

beforeEach(() => {
  conversationOpened(null);
  for (const id of kept()) conversationOpened(id);
  conversationOpened(null);
});

describe("unread marks", () => {
  it("marks a conversation a reply landed in while you were somewhere else", () => {
    conversationOpened("room_a");
    replyArrived("room_b");

    expect(kept()).toEqual(["room_b"]);
  });

  it("clears the mark when the conversation is opened", () => {
    replyArrived("room_b");
    conversationOpened("room_b");

    expect(kept()).toEqual([]);
  });

  it("marks a conversation once however many replies land in it", () => {
    replyArrived("room_b");
    replyArrived("room_b");

    expect(kept()).toEqual(["room_b"]);
  });
});
