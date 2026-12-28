# CLAUDE.md

This file tells Claude Code where mote's truth lives and what every change owes. Facts live in code or in the docs below.

## What mote is

mote is an Electron app for Markdown note vaults on the Mac. The docs are written in Chinese. Each has one job:

- `CONTEXT.md` is the glossary. Use its terms in docs, code, and replies. Add a new term there before a doc uses it.
- `ARCHITECTURE.md` is the module map, the state owners, and the invariants.
- `docs/features.md` is the single source for the goal, the scope and the data behind it, the only list of features with status and evidence, the development order (its steps), performance targets, and the acceptance checklist. Plan work from it.
- `docs/adr/` holds architecture decision records. Never edit a decision; write a new ADR that replaces it.
- `docs/plans/step-N.md` is the implementation plan for one step.
- `docs/guardrails.md` maps each class of past bug to the type, lint rule or test that prevents it.

Types and the IPC contract live only in code (`src/core/ipc.ts`). Do not copy them into docs.

Read `docs/features.md` and `ARCHITECTURE.md` before changing scope or architecture. If code and docs disagree, update the doc in the same change.

## How to work

- Code is the only truth. A rule lives in the type, lint rule, or test that enforces it. This file and the docs point to that check; they do not repeat the rule.
- Shift left. Put a check where the mistake is made: a type first, then a lint rule, then a test. A rule a check cannot express goes in `ARCHITECTURE.md` as an invariant.
- First principles. Before writing a rule down, ask what breaks without it and which check stops that. If no check exists, add one.

## What every change owes

- A feature changes: update its row in `docs/features.md` in the same change: status, evidence, and notes.
- Scope changes: edit `docs/features.md` and record the reason and date in the notes column.
- An architecture decision is made: add an ADR. When it is implemented, change its status line.
- A bug is fixed: add a fast-check property test that fails without the fix, and register it in `tests/bugs/bugs.json` with a mutant patch, as `tests/bugs/README.md` says.

## Commands

`package.json` scripts and the header comment of each `tools/*.mjs` are the command list. `npm test` runs the checks, including `tools/check-docs.mjs`; when a check fails, its error says the fix.
