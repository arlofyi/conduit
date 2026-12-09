import { closestCorners, type ClientRect, type DroppableContainer } from "@dnd-kit/core";
import { describe, expect, it } from "vitest";
import { boardCollision, COLUMN_PREFIX } from "./boardCollision";

const rect = (left: number, top: number, width: number, height: number): ClientRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

/** Three columns 280 wide and 800 tall. "todo" and "review" hold a card each; "doing" between them is empty. */
const rects: Record<string, ClientRect> = {
  [COLUMN_PREFIX + "todo"]: rect(0, 40, 280, 800),
  [COLUMN_PREFIX + "doing"]: rect(280, 40, 280, 800),
  [COLUMN_PREFIX + "review"]: rect(560, 40, 280, 800),
  a: rect(4, 44, 272, 80),
  b: rect(564, 44, 272, 80),
};
const cards: Record<string, string[]> = { todo: ["a"], doing: [], review: ["b"] };

function args(pointer: { x: number; y: number } | null, collisionRect: ClientRect) {
  const droppableContainers = Object.keys(rects).map(
    (id) => ({ id, rect: { current: rects[id]! }, disabled: false, data: { current: {} } }) as unknown as DroppableContainer,
  );
  return {
    active: { id: "a" } as never,
    collisionRect,
    droppableRects: new Map(Object.entries(rects)),
    droppableContainers,
    pointerCoordinates: pointer,
  };
}

const detect = boardCollision((column) => cards[column] ?? []);

describe("boardCollision", () => {
  it("drops into an empty column the pointer is in", () => {
    // Card "a" dragged to the top of the empty middle column.
    const dragged = args({ x: 420, y: 90 }, rect(284, 50, 272, 80));
    expect(detect(dragged)[0]?.id).toBe(COLUMN_PREFIX + "doing");
    // What the board did before: a card in the column beside it wins.
    expect(String(closestCorners(dragged)[0]?.id).startsWith(COLUMN_PREFIX)).toBe(false);
  });

  it("answers the card under the pointer", () => {
    expect(detect(args({ x: 700, y: 80 }, rect(564, 50, 272, 80)))[0]?.id).toBe("b");
  });

  it("answers the nearest card of the column when the pointer is below its cards", () => {
    expect(detect(args({ x: 700, y: 600 }, rect(564, 560, 272, 80)))[0]?.id).toBe("b");
  });

  it("answers nothing when the pointer is off the board", () => {
    expect(detect(args({ x: 2000, y: 2000 }, rect(1900, 1900, 272, 80)))).toEqual([]);
  });

  it("keeps closestCorners for a keyboard drag, which has no pointer", () => {
    const dragged = args(null, rect(564, 50, 272, 80));
    expect(detect(dragged)[0]?.id).toBe(closestCorners(dragged)[0]?.id);
  });
});
