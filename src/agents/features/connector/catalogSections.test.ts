import type { CatalogEntry } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { catalogSections, tintOf } from "./catalogSections";

const entry = (name: string, category: CatalogEntry["category"], summary: string): CatalogEntry => ({
  id: name.toLowerCase(),
  name,
  category,
  summary,
  url: `https://mcp.${name.toLowerCase()}.example`,
  auth: "oauth",
});

const ENTRIES = [
  entry("Stripe", "Money", "Customers, payments and invoices."),
  entry("Neon", "Data", "Postgres projects and queries."),
  entry("Sentry", "Engineering", "Errors in your apps."),
  entry("Supabase", "Data", "Databases, auth and storage."),
];

const shape = (search: string) =>
  catalogSections(ENTRIES, search).map((section) => [section.category, section.entries.map((item) => item.name)]);

describe("catalogSections", () => {
  it("puts every service under its heading, headings in reading order", () => {
    expect(shape("")).toEqual([
      ["Engineering", ["Sentry"]],
      ["Data", ["Neon", "Supabase"]],
      ["Money", ["Stripe"]],
    ]);
  });

  it("finds a service by its name, by what it is for, or by its heading", () => {
    expect(shape("sen")).toEqual([["Engineering", ["Sentry"]]]);
    expect(shape("payments")).toEqual([["Money", ["Stripe"]]]);
    expect(shape("data")).toEqual([["Data", ["Neon", "Supabase"]]]);
  });

  it("needs every word typed to match, and drops headings left empty", () => {
    expect(shape("data auth")).toEqual([["Data", ["Supabase"]]]);
    expect(shape("nothing like this")).toEqual([]);
  });
});

describe("tintOf", () => {
  it("gives a service the same color every time", () => {
    expect(tintOf("sentry")).toBe(tintOf("sentry"));
    expect(tintOf("sentry")).not.toBe(tintOf("linear"));
  });
});
