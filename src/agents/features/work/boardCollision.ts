import { closestCorners, pointerWithin, type CollisionDetection } from "@dnd-kit/core";

/** A column is a drop target too, so a card can land in an empty one. TaskRef ids never start like this. */
export const COLUMN_PREFIX = "column:";

/**
 * What a dragged card is over.
 *
 * The pointer decides the column. `closestCorners` alone compares the card's corners with
 * every target's, and an empty column is one tall box whose bottom corners are far away,
 * so a card in the column beside it always won: a card could only be dropped in a column
 * that already held one. Inside the column the pointer is in, the nearest card gives the
 * place; a column with no card is itself the target.
 *
 * A keyboard drag has no pointer and keeps `closestCorners`.
 */
export function boardCollision(cardsIn: (column: string) => readonly string[]): CollisionDetection {
  return (args) => {
    const within = pointerWithin(args);
    if (within.length === 0) return args.pointerCoordinates ? [] : closestCorners(args);

    const card = within.find((hit) => !String(hit.id).startsWith(COLUMN_PREFIX));
    if (card) return [card];

    const column = within[0]!;
    const ids = cardsIn(String(column.id).slice(COLUMN_PREFIX.length));
    const cards = args.droppableContainers.filter((target) => ids.includes(String(target.id)));
    const nearest = cards.length > 0 ? closestCorners({ ...args, droppableContainers: cards }) : [];
    return nearest.length > 0 ? nearest : [column];
  };
}
