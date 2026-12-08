# Docs vault, stage 3: the graph

Design: `docs/superpowers/specs/2026-12-08-docs-obsidian-vault-design.md`, section
"The graph". Stages 1 (vault, reader) and 2 (editor) are built. This plan adds the global
graph, its settings panel, the `graph.json` starting values and the local graph.

Branch: `feat/docs-graph`, cut from `main` after `feat/docs-editor` is merged.

## What already exists and is reused

- The index (`VaultIndex` in `src/docs/types.ts`) already holds everything the graph
  needs: every note with its resolved and unresolved links and its tags, and every other
  file. **No new Rust is needed to build the graph.**
- `ObsidianSettings.graph` (`vault.rs`) already carries the vault's `.obsidian/graph.json`
  as raw JSON. It is read only; nothing is written back.
- Tabs (`src/docs/tabs.ts`) hold vault paths. The graph tab is a tab whose path is the
  reserved name `conduit:graph`, which no vault path can be (`check_rel` refuses a colon
  on Windows, and no file is named that). `dropMissing` must keep it.
- Preferences: `conduit.docs` in `localStorage`, per vault (`docsStore.ts`).
- The content security policy already allows a worker from `'self'` and `blob:`.

## Rules that hold for every task

- One heavy command at a time on this machine: `cargo ... -j 2`, never two builds, no
  cross-compile, and `pnpm build:e2e` only when nothing else is building.
- Pure logic first, each with a colocated vitest file. The worker and the canvas are
  wiring over pure modules, as `NoteEditor.tsx` is over `buffer.ts` and `preview.ts`.
- The simulation never runs on the main thread: that thread carries terminal keystrokes.
- Nothing is written into `.obsidian/`.
- New dependencies: `d3-force` and `d3-quadtree` only (small, no DOM). No `d3` bundle.

## Task 1: build the graph from the index (pure)

`src/docs/graph/build.ts` + test.

- `buildGraph(index, filters) -> { nodes, edges }`.
  - Node kinds: `note`, `unresolved` (one per distinct unresolved target, keyed by the
    lower-cased target), `tag`, `attachment`.
  - Node fields: `id` (the vault path, `?target` for unresolved, `#tag` for a tag),
    `kind`, `label`, `degree` (links in plus out), `mtimeMs` (for Animate).
  - Edges are undirected for layout and keep `directed: from -> to` for arrows. Several
    links between the same two notes are one edge with a count. A link to itself is no
    edge.
- Filters (all pure, applied here): `showTags`, `showAttachments`, `existingOnly`
  (drops unresolved nodes), `showOrphans` (a node with no edge), and `query`.
- `src/docs/graph/query.ts` + test: parse `tag:x`, `path:x`, `file:x`, plain words,
  quoted phrases and a leading `-` to exclude; `matches(query, node, note)`.
  Plain words match the note name, not its text (the text is not in the index).
- Group colours: `colourFor(node, groups)` returns the first matching group's colour.

Tests: a five-note fixture covering each node kind, each filter on and off, duplicate
links folding into one edge, an alias link resolving to its note, orphan removal after
filtering (a note whose only neighbour was filtered out becomes an orphan), every query
operator and exclusion, first-group-wins.

## Task 2: local graph (pure)

`src/docs/graph/local.ts` + test.

- `neighbourhood(graph, centre, { depth 1..5, incoming, outgoing, neighbourLinks })`.
  Breadth first from the centre along the allowed directions; `neighbourLinks` decides
  whether edges between two non-centre nodes are kept.

Tests: depth 1, 2 and 5 on a chain; incoming only; outgoing only; neighbour links off
keeps only edges on a shortest path from the centre; a centre that is not in the graph
gives an empty graph.

## Task 3: settings and the `graph.json` mapping (pure)

`src/docs/graph/settings.ts` + test.

- `GraphSettings`: filters, groups, display (arrows, text fade, node size, link
  thickness), forces (centre, repel, link, link distance), and the local-graph switches.
- `fromObsidian(json: unknown) -> GraphSettings`: reads `showTags`, `showAttachments`,
  `hideUnresolved`, `showOrphans`, `colorGroups` (Obsidian stores a colour as
  `{ a, rgb }` with `rgb` an integer), `showArrow`, `textFadeMultiplier`,
  `nodeSizeMultiplier`, `lineSizeMultiplier`, `centerStrength`, `repelStrength`,
  `linkStrength`, `linkDistance`, `search`. Every field is optional; a wrong type falls
  back to the default for that field alone. Numbers are clamped to Obsidian's slider
  ranges.
- `forceParams(settings) -> { centre, charge, linkStrength, linkDistance, collide }`:
  the named constants that turn slider numbers into `d3-force` parameters, one comment
  each. Tuned by eye in task 7.
- Stored per vault under `conduit.docs` as `graph` (global) and `localGraph`. The stored
  value wins over `graph.json`; with nothing stored, `graph.json` is the start.

Tests: Obsidian's own default file maps to the defaults; a file with every field set
round-trips its meaning; garbage (`null`, an array, strings where numbers go) gives
defaults; the colour integer becomes `#rrggbb`; clamping.

## Task 4: the simulation worker

`src/docs/graph/sim.ts` (pure step logic over `d3-force`, testable in node) and
`src/docs/graph/sim.worker.ts` (the message loop).

- Messages in: `set` (nodes, edges, params; keeps the position of any node id already
  known, places a new node beside a known neighbour, else near the centre), `params`,
  `pin` / `move` / `release` (a dragged node), `reheat`, `stop`.
- Messages out: `tick` with a transferred `Float32Array` of `x, y` per node in the order
  of the last `set`, at most one per animation frame's worth of time; `idle` when alpha
  falls below the floor (the main thread then stops drawing).
- The worker is created with `new Worker(new URL("./sim.worker.ts", import.meta.url),
  { type: "module" })`, which Vite bundles to a same-origin file.

Tests (on `sim.ts`, no worker): positions survive a `set` that adds one node; a new node
starts near its neighbour; a removed node's slot is gone and the others keep theirs; a
pinned node does not move across ticks; the simulation reaches `idle` on a small graph.

## Task 5: the renderer and interaction

`src/docs/graph/GraphRenderer.ts` (Canvas 2D, no React) and
`src/docs/graph/hit.ts` + test (pure: screen-to-world, world-to-screen, zoom about a
point, nearest node within radius using `d3-quadtree`).

- Device-pixel-ratio aware; redraws only on a tick, a view change or a hover change.
- Draw order: edges, arrows when on and zoomed in enough, nodes, labels. Node radius
  from degree and the node-size setting. Labels fade in by zoom and the text-fade
  setting. Colours come from Conduit's theme variables read once per theme change, with
  group colours over them; unresolved nodes are dimmer.
- Hover: the node, its neighbours and their edges at full strength, the rest faded.
- Pointer: drag on empty space pans; wheel and pinch zoom about the pointer; drag on a
  node pins and moves it, release unpins; click opens the note; ⌘-click opens it in a new
  tab; right-click offers Open, Open in new tab and Reveal in tree. A click on an
  unresolved node offers to create that note (the same path a click on an unresolved
  link takes).
- A drag of more than a few pixels is never a click.

Tests (`hit.ts`): the transforms invert each other; zoom about a point keeps that point
fixed; nearest-node picks the closer of two overlapping nodes and nothing outside the
radius.

## Task 6: the view, the tab and the settings panel

- `src/docs/graph/GraphView.tsx`: owns the canvas, the worker and the settings panel.
  Rebuilds the graph (task 1) when the index or filters change and sends `set`, so a
  vault change moves nothing that was already placed. Stops the worker when hidden and
  when unmounted; a hidden graph costs nothing.
- `src/docs/graph/GraphPanel.tsx`: the four groups (Filters, Groups, Display, Forces)
  with Conduit's own controls (`Dropdown.tsx`, no native selects), a reset to the
  vault's own `graph.json`, and Animate (replays nodes in order of `mtimeMs`; the
  creation time is not in the index, and the panel says "by last change").
- Tab: `tabs.ts` gets `GRAPH_TAB = "conduit:graph"`; `NotePane.tsx` draws `GraphView`
  for it instead of an editor and labels the tab "Graph"; `docsStore.dropMissing` keeps
  it; the mode menu and the side column are hidden for it.
- A graph button at the top of the left column opens or focuses that tab.
- Local graph: a third section in `NoteSide.tsx` (above Backlinks, collapsible, its own
  small settings: depth and the three switches), and "Open local graph" in the note's
  More menu opens it as a tab (`conduit:graph:<path>`), which follows renames through
  `followMove`.

Tests: `tabs.test.ts` additions (the graph tab opens once, is focused when asked again,
survives `dropMissing`, a local graph tab follows a rename and closes when its note is
deleted).

## Task 7: tuning, performance, record

- Tune `forceParams` against Obsidian on the same vault (by eye, the user's copy), and
  write the constants down with a comment each.
- A generated 5,000-note vault (script in the scratchpad, not the repo): the index
  build, the first layout, frame rate while panning, and typing latency in a terminal
  while the simulation runs. Edge drawing is batched into one path per colour; labels
  are skipped below their fade threshold; if 5,000 nodes still drop frames, edges are
  drawn only while the simulation is idle or the view is still.
- e2e: one test in `e2e/docs-vault.e2e.ts`: open the graph, wait for `idle`, read the
  node count from a `data-nodes` attribute on the canvas, click a node through a test
  hook that returns a node's screen position, and see its note open.
- `CHANGELOG.md` bullets under `## Unreleased`; "Where Docs lives" in `CLAUDE.md` gains
  the graph rules (worker only, positions kept across changes, `graph.json` read never
  written, the reserved tab name).
- Full gate, then a fresh whole-branch review, then the finishing menu.

## Not in this stage

- Writing graph settings back to `.obsidian/graph.json`.
- Matching Obsidian's layout number for number.
- Words in note text as a graph filter (needs the text; the vault search has it, the
  index does not).
- WebGL. Canvas 2D is the design's choice; the renderer sits behind one class so it can
  be replaced if 5,000 nodes proves too many.

## Questions for the founder

1. Animate replays by last-changed time, because creation time is not indexed. Adding
   creation time is a small Rust change (one more stat field). Wanted?
2. A click on an unresolved node: create the note at once (as Obsidian does), or ask
   first? The plan asks nothing and creates, to match.
