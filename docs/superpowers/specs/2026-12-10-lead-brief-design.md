# A Lead's brief: readable, editable, kept current

Date: 2026-12-10. Approved by the founder (approach A; "full control").

## Why

A project's Lead knows its project through its brief, a document it wrote once by reading
the repo. Three things were wrong:

1. A hired agent on a schedule (Project Manager) was not told it can ask Leads and have
   briefs written, so it reported "no project has a brief and I cannot reach the Leads"
   while holding `ask_lead`, `read_brief` and `write_briefs`.
2. Nobody could see or change a brief. The engine had no route to save one, and the only
   screen that drew one (`BriefTab`) was never mounted in Conduit. A Lead asked the
   person to "paste this into your brief in Conduit": there was nowhere to paste.
3. A project's brief was written once and never again, so it described the project as it
   was the day it was first needed.

The founder wants to read and edit a brief from the Lead window, so that anything the
brief should know, they can tell it.

## Approaches

- **A. The person's part is kept separately (chosen).** A brief has two parts: the
  Lead's document and "From you", which only the person writes. A refresh rewrites the
  Lead's part only, so what the person said always survives, and the Lead knows which
  facts came from them. The person can still edit the Lead's part.
- B. One document, merged on refresh: reads naturally, but a model can drop or reword the
  person's lines.
- C. An edit freezes the brief against refreshes: simple, but it goes stale again.

## Design

- **Storage:** a new versioned table `brief_notes` (project id, version, body, written
  at), kept like `briefs` so an edit can be undone. Ledger: `readBriefNotes`,
  `writeBriefNotes`. At most `BRIEF_NOTES_MAX_CHARS` (8,000). An empty body clears it.
- **What a Lead knows:** after "Your brief" comes "What the person told you", which
  outranks the brief and the repo where they disagree. The same for a product's Lead,
  the Conduit Lead, a Lead answering `ask_lead`, and the summaries hired agents and
  product Leads are given. `read_brief` returns both parts.
- **Editing:** `PUT /api/projects/:id/brief` stores the person's version of the Lead's
  part (`writtenBy: "user"`); `PUT /api/projects/:id/brief-notes` stores "From you".
  `GET /api/projects/:id/brief` answers `{ brief, notes, refreshing }`. Projects and
  products only.
- **Refresh:** `POST /api/projects/:id/brief/refresh` starts a rewrite in the background.
  The Lead is handed its last brief (and told to keep a person's edits unless the repo now
  shows them untrue) and "From you". One write per project at a time (the existing
  in-flight map).
- **Stale:** a project's brief is stale once `STALE_AFTER_COMMITS` (10) commits have
  landed since it was written (`git rev-list --count --since`). When a Lead's turn
  begins, a stale brief is refreshed in the background (checked at most every 30 min
  per project); the turn uses the brief as it stands. `write_briefs` also refreshes stale
  ones. A product's brief keeps its own rule (its repo list changed).
- **Scheduled runs inside Conduit** are told to ask a Lead, read a brief, and have
  missing or stale briefs written.
- **Window:** a Brief button in the Lead chat's header opens a dialog: "From you"
  (always editable), the Lead's brief (drawn as Markdown, Edit to change it), which
  version and who wrote it, and Refresh. While a rewrite runs the dialog says so and
  reads again every few seconds.

## Left to the builder

Exact wording, the dialog's layout, test cases.
