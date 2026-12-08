import type { CatalogCategory, CatalogEntry } from "@rooms/shared";

/** One heading of the collection with the services under it. */
export interface CatalogSection {
  category: CatalogCategory;
  entries: CatalogEntry[];
}

/** The order the collection is read in: what a builder reaches for first comes first. */
const CATEGORY_ORDER: readonly CatalogCategory[] = ["Engineering", "Planning", "Data", "Money", "Customers", "Knowledge"];

/**
 * The collection as it is shown: under its headings, narrowed to what was
 * typed. A search matches a service's name, what it is for, or its heading,
 * so "payments" finds Stripe and "data" finds every database.
 */
export function catalogSections(entries: readonly CatalogEntry[], search: string): CatalogSection[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (entry: CatalogEntry) => {
    const text = `${entry.name} ${entry.summary} ${entry.category}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };

  return CATEGORY_ORDER.map((category) => ({
    category,
    entries: entries.filter((entry) => entry.category === category && matches(entry)),
  })).filter((section) => section.entries.length > 0);
}

/** A stable hue for a service with no color of its own, so its letter looks the same everywhere. */
export function tintOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `oklch(72% 0.11 ${hash})`;
}
