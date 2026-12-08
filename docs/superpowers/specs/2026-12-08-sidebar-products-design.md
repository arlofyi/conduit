# Products: groups of projects in the sidebar (part 2 of 2)

Date: 2026-12-08. Status: approved by the founder ("Proceed"). Builds on
`2026-12-08-sidebar-attention-design.md`.

## Intent

Part 1 made a project say what it is doing and folded idle ones away. With many projects
that still leaves a long flat list of unrelated names. Conduit Rooms groups repos under a
**product** ("Arlo" holds `arlo`, `open-graph-memory`, ...); the founder wants the same,
and wants to sort products as well as projects.

In Rooms a product also has a lead chat, a persona and schedules. Conduit has none of
those: here a product is a group only — a name, a colour, and its member projects.

## Goals

1. Make a product, name it, colour it, put projects under it, take them out, remove it.
2. A product row shows the most pressing status among its projects.
3. Inside a product, busy projects are listed and idle ones fold behind "N quiet repos".
4. Products sort with loose projects: by urgency, then by the user's drag order.

## Non-goals

- A product-level chat, persona, brief or schedule.
- Products on the phone: the `projects` frame is unchanged (flat).
- Agent tools for products (`conduit-app` MCP). `project_reorder` keeps working.
- Nesting products inside products.

## Anti-goals

- **Removing a product must never remove a project or a session.** It only ungroups.
- **An old `state.json` must load unchanged**, and a new one must still load in an older
  build (an unreadable store is an empty store, and the orphan sweep then kills every
  running session). New fields are `#[serde(default)]`; a project in no product writes no
  `productId` key.
- A project whose product is gone must never fall out of sight: it is drawn as loose.
- No second ordering that can disagree with the project list.

## Approaches

1. **Rust store, order derived from the project list (picked).** `products` (id, name,
   colour, profile) in `state.json`; `productId` on a project. A product sits where its
   first member sits; dragging a product moves its members as one block.
2. `localStorage`, like the canvas. Rejected: this is the user's organisation of their
   work, not a view preference; storage can be cleared, and other windows would not see it.
3. A separate stored order of top-level rows. Rejected: two orders that can disagree.

## Design

### Stored (Rust, `store.rs`)

- `Product { id, name, color: Option<String>, profile_id: Option<String> }`,
  `PersistState.products` (`#[serde(default)]`).
- `Project.product_id: Option<String>` (`#[serde(default)]`, skipped when `None`).
- Store methods, each saved at once: `list_products`, `add_product(name, profile_id)`,
  `rename_product`, `set_product_color`, `remove_product` (clears `product_id` on its
  members), `set_project_product(project, Option<product>)` (an unknown product is
  refused), `move_projects_block(ids, anchor, after)` — moves those projects, keeping
  their relative order, to just before/after the project `anchor` (None = the end).
- Tauri commands of the same names. No change to `bridge_view` (it builds the phone's
  frame field by field) or to `app_control`.

### Arranged (`src/sidebarArrange.ts`)

`arrangeSidebar` takes the products to show as a fourth argument and returns a second
entry kind:

```ts
{ kind: "product"; product; status; repos: {project, status}[]; quietRepos: project[] }
```

- A project is a member when its `productId` names a product that was passed in; else it
  is loose, exactly as in part 1.
- Product status = the most pressing among ALL its members.
- `repos` = members that are kept (part 1's rule: not idle, selected, or a started
  session), most pressing first, the user's order on ties. `quietRepos` = the rest.
- A product is always an entry, even with only quiet repos or none: it was made on
  purpose. Top-level `quiet` holds loose projects only.
- Order of entries: rank, then position. A product's position is its first member's index
  in the project list; an empty product comes after everything, in `products` order.

Which products a window shows (`productsToShow`, pure): one with a member among the
visible projects; or one with no members anywhere whose own `profileId` is in the profile.

### Drawn (`Sidebar.tsx`)

- `ProductBlock`: chevron, stack icon in the product's colour, bold name, status, menu
  dots. Children: its `repos` as nested `ProjectBlock`s, then `N quiet repos` (singular
  `1 quiet repo`), then those repos when that fold is open. No members: "No projects yet".
  Open/closed and its quiet fold are remembered per product in `localStorage`.
- Product menu: Color swatches (same control as a project's), "Name and projects",
  divider, "Remove product" (confirm; says the projects stay).
- Project menu gains a "Product" group: one row per product (ticked when current) and
  "No product".
- "Name and projects" / "New product" is one dialog: a name field and a checklist of the
  visible projects.
- The Projects `+` opens a two-row menu: Add project, New product.

### Dragging

Where a row is dropped is where it lives.

- A project dropped on a project: reorder as today, and it takes the target's product
  (or none, if the target is loose).
- A project dropped on a product's head: the middle joins it; the top or bottom quarter
  places it before or after the product as a loose project.
- A product dropped on a product or a loose project: its members move as one block
  before/after. A product cannot be dropped into a product.

## Tests

Rust: a state with no `products`/`productId` loads; a round trip keeps both; a loose
project writes no `productId` key; `remove_product` ungroups and keeps the projects;
`set_project_product` refuses an unknown product; `move_projects_block` (before, after,
end, keeps relative order, ignores unknown ids, anchor inside the block is a no-op).

TypeScript: members grouped, unknown `productId` is loose; product status is the most
pressing member's; kept vs quiet repos; an all-quiet product is still an entry and its
repos are not in top-level `quiet`; an empty product is an entry, last; products and
loose projects interleave by rank then position; every project appears exactly once;
`productsToShow`.
