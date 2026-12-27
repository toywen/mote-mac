# CLAUDE.md

This file tells Claude Code where mote's truth lives and what every change owes. Facts live in code or in the docs below.

## What mote is

mote is an Electron app that replaces Obsidian on the Mac for any existing Obsidian vault. `~/life-os` is the main test vault, not the target. The docs are written in Chinese. Each has one job:

- `CONTEXT.md` is the glossary. Use its terms in docs, code, and replies. Add a new term there before a doc uses it.
- `ARCHITECTURE.md` is the module map, the state owners, and the invariants.
- `docs/features.md` is the single source for the goal, the scope and the data behind it, the only list of features with status and evidence, the development order (its steps), performance targets, and the acceptance checklist. Plan work from it.
- `docs/adr/` holds architecture decision records. Never edit a decision; write a new ADR that replaces it.
- `docs/plans/step-N.md` is the implementation plan for one step.
- `docs/guardrails.md` maps each class of past bug to the type, lint rule or test that prevents it.

Types and the IPC contract live only in code (`src/core/ipc.ts`). Do not copy them into docs.

Read `docs/features.md` and `ARCHITECTURE.md` before changing scope or architecture. If code and docs disagree, update the doc in the same change.

## 输出原则：让我最快看懂

1. 先选形式：有结构或流程就画图；有动态过程或需要探索就做单文件 HTML；其他情况用文字。拿不准时用文字。
2. 一个概念只用一个词，不换同义词。术语第一次出现时定义。
3. 用常见词，不用套话（用"用"不用"利用"，用 use 不用 utilize）。
4. 一句只说一件事。用主动语态，写清谁做什么。步骤用祈使句。
5. 句子要短：中文不超过 40 字，英文不超过 25 词。
6. 一段一个主题，第一句给结论。
7. 论证、细微比较和引用可以放宽句子规则，但仍然要一词一义。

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
