import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDb, type Db } from "./db";
import { insertMessage, listMessagePage } from "./messages";

let db: Db;
const ROOM = "dm_test";

/** Sends `count` messages, each a millisecond after the last so their ids sort in the order sent. */
function send(count: number): string[] {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(insertMessage(db, { conversationId: ROOM, authorKind: "user", body: `message ${index}`, status: "complete" }).id);
  }
  return ids.sort();
}

beforeEach(() => {
  db = openMemoryDb();
});

describe("a page of a conversation", () => {
  it("is the newest messages, oldest first, and says that older ones exist", () => {
    const ids = send(7);

    const page = listMessagePage(db, ROOM, 3);

    expect(page.messages.map((message) => message.id)).toEqual(ids.slice(4));
    expect(page.hasEarlier).toBe(true);
  });

  it("ends just before the message it is asked to come before", () => {
    const ids = send(7);

    const page = listMessagePage(db, ROOM, 3, ids[4]);

    expect(page.messages.map((message) => message.id)).toEqual(ids.slice(1, 4));
    expect(page.hasEarlier).toBe(true);
  });

  it("says nothing older exists once it reaches the first message", () => {
    const ids = send(7);

    expect(listMessagePage(db, ROOM, 3, ids[1])).toMatchObject({ hasEarlier: false, messages: [{ id: ids[0] }] });
    expect(listMessagePage(db, ROOM, 7).hasEarlier).toBe(false);
  });

  it("holds only its own conversation's messages", () => {
    send(2);
    insertMessage(db, { conversationId: "dm_other", authorKind: "user", body: "elsewhere", status: "complete" });

    expect(listMessagePage(db, ROOM, 10).messages).toHaveLength(2);
  });
});
