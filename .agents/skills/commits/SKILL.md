---
name: commits
description: How to write commit messages in thumbjar. Use whenever committing here. Covers subject conventions, the short behaviour-first body, commit-type selection (including the changeset rule that CI enforces), the failing-test-first split, and fixup discipline, with real exemplars from the repo history.
---

# Writing thumbjar commits

## Subject

- Conventional, lowercase, imperative: `fix:`, `feat:`, `refactor:`, `test:`, `chore:`, `docs:`, `ci:`.
- No scope. thumbjar is one package, so `fix(ios):` adds nothing. Only Renovate's `chore(deps):`/`fix(deps):` keep one.
- The subject names the **actual change or contract**, never vague intent:
  - ✅ `fix: tap the iOS space key by position when committing a compose step`
  - ✅ `fix: start the page server before the device boots`
  - ❌ `fix: iPad space bug`, ❌ `fix: improve iOS stability`
- A `fix:`/`feat:` subject is also the changeset's first line, so it is written for the test author: what they observe, naming only public surface (the `jar(context)` chain and its steps, `thumbjar/vitest` helpers, `thumbjar/page`, CLI commands and flags, files in `out/` such as `verdict.json` and `calls.jsonl`). Write the changeset first and take its first line as the subject. Internal names (driver modules, key-map helpers, Appium capabilities) go in the body.
  - ✅ `fix: keep the emoji keyboard enabled across iOS simulator reboots`
  - ❌ `fix: append emoji@sw=Emoji in keyboardsFor and bump the key-map cache to v5`
- `refactor:`, `test:`, `chore:` and other subjects with no changeset name the internal mechanism directly.
- Backticks around code identifiers in subject and body.
- No em dashes and no semicolons in subject or body. Use commas, colons, parentheses or separate sentences.
- **Name the mechanism, not a mind.** Pages, drivers, keyboards and devices don't see, know, want or think. Say what is recorded, sent, read, tapped or returned, and under which condition: "records touch and focus events when the keyboard wait times out", not "records what the page saw".
- Never reference people, ticket IDs, internal decision records or who decided, in subjects, bodies or branch names. Branches are named after the change (`fix/ios-space-commit-by-position`).
- No trailers that credit a tool or an agent as an author.

## Type selection

- A commit that **adds a changeset is `fix:` or `feat:`**, never `refactor:`/`chore:`/`docs:`. The `checks / commits` job enforces this. A commit that only edits an existing changeset (a wording fix, say) can be `docs:` or `chore:`.
- The rule runs both ways: a `fix:`/`feat:` **must add or edit a changeset in the same commit**. No changeset means it is not a fix or feat: retype it (`refactor:` for code changes with no releasable behaviour change, `test:`, `docs:`, `ci:` or `chore:` otherwise). The same job fails a `fix:`/`feat:` commit without its own changeset (Renovate commits are exempt when a later bot commit adds the changeset), so a follow-up fix on a PR either amends the PR's changeset (a sentence that describes the follow-up) or is not typed `fix:`.
- Changes under `e2e/`, `site/`, `site-src/` and `.github/` don't ship in the package: `test:`, `docs:` or `ci:`, no changeset.
- Docs-only changes to `docs/`, `README.md` or `skills/thumbjar/` are `docs:`, unless they correct a published promise users act on. Then they are a `fix:` with a patch changeset.
- Renovate titles dependency updates `chore(deps):` or `fix(deps):`. A `fix(deps):` commit cuts a patch release, so tooling-only bumps stay `chore`.

## Order: the failing test first

A bug fix or behaviour change lands as two commits, in this order:

1. `test:` commit with the test that fails on the current code (a unit test, or an e2e scenario when only a device shows the behaviour). Its subject says what the test pins: `test: cover iOS compose commits with different space key names`.
2. `fix:`/`feat:` commit that makes it pass, with the changeset.

Refactors are split from fixes. Tests pinning an existing contract get their own `test:` commit.

## Body

A short paragraph, behaviour first, about sixty words at most:

1. What was wrong, as the failure a test or a run hit (the step, the platform, the keyboard, the error).
2. The new mechanism, in the terms of the code.
3. Any behaviour change a reviewer could miss, as a plain sentence ("Return is still tapped only when a composition stays open.").

Everything longer belongs in the PR description, and specifics belong in the tests. Trivial commits get **no body**. Never the words "delta" or "rides along", and no labels such as "One additional change:".

## Fixups

Before review, fold changes into the logical commit they belong to. Once a PR is **in review**, keep follow-ups as separate commits until the reviewer has seen them, then fold them into the logical commits before merge (`git commit --fixup <sha>` and `git rebase -i --autosquash` do this). The `checks / commits` job fails while any `fixup!`/`squash!`/`amend!` subject is on the PR, and some contributor setups refuse to push one, so a conventional follow-up commit (a `fix:` that amends the PR's changeset) is fine too. Merge-time history is clean logical commits, never a trail of "address review feedback".

When a `test:` commit sits between a `fix:` commit and its fixup, autosquash can reorder or conflict. In that case write the follow-up as its own `fix:` commit that amends the PR's changeset.

## Exemplars (real, from the repo, bodies reflowed for display)

### fix with a measured cause (`1fe24e6`)

```
fix: start the page server before the device boots

Wait for the page after device selection so server startup avoids
post-boot host contention. If the server exits during boot, report it
before preparation. Keep the port wait at 120 seconds and stop the
server at the end of each attempt.
```

Why it's good: the subject is the contract a user observes (order of startup), the body names the new order, the new failure report, and what deliberately stayed the same (the 120 second wait).

### fix with an upgrade consequence (`057c268`)

```
fix: keep the emoji keyboard enabled across iOS simulator reboots

Seed emoji last so the bottom row stays consistent across runs. Reseed
booted simulators missing emoji and fail preparation if it disappears
after boot. Rebuild cached maps once because v4 maps may have been
walked without emoji.
```

Why it's good: three sentences, each a mechanism, and the last one volunteers the cost a user will notice (one rebuilt key map).

### the failing test first (`d8a6cbf`'s pair)

```
test: walk the iPad auto-capitals page from real keyboard sources
fix: reach the iPad auto-capitals page when the iOS key-map walk resets
```

Why it's good: the `test:` subject says what is pinned, the `fix:` subject what changes for the user, and the two commits are reviewable on their own.

## Anti-patterns

- Subject naming the symptom or the flake ("fix iOS flake", "fix stale element").
- A `fix:` that adds a retry or raises a timeout without a measured cause. A flake gets a measured cause first, and the commit names that cause.
- Bodies that restate the diff ("changed X to Y") without the failure.
- Mixing a refactor into a fix commit, or tests into either.
- `refactor:`/`chore:`/`docs:` on a commit that carries a changeset.
- "Address review feedback" commits surviving to merge.
