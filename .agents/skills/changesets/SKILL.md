---
name: changesets
description: How to write changesets in thumbjar. Use whenever adding a .changeset/*.md file or deciding whether a change needs one. Covers bump selection (patch/minor/major/none), the subject-mirrors-commit rule, prose for the test author, and API changesets, with real exemplars from the repo history.
---

# Writing thumbjar changesets

The reader is someone who writes device tests with thumbjar and reads `CHANGELOG.md` before upgrading. They know their tests, `jar(context)`, `thumbjar run` and `out/`. They don't know thumbjar's drivers.

## When and what bump

- **One changeset per user-facing change.** Create it with `pnpm exec changeset`, or write the file by hand. The filename is slug-style and names the change (`ios-compose-space.md`, `ipad-auto-capitals.md`), not the PR.
- `fix:` or a user-visible behaviour change → **patch**. New API (a step, a `thumbjar/vitest` helper, a CLI flag, a field in `verdict.json` or `calls.jsonl`) → **minor**.
- **Major** only for a breaking change, and only once the maintainer has agreed to it.
- **No changeset** for internal refactors, tests, e2e scenarios, CI, the site, or dependency regrouping with no resolved-version change.
- Corollary: a commit that ships a changeset is `fix:`/`feat:` (see the `commits` skill). CI enforces both directions for changesets a commit adds.

## Shape

```
---
'thumbjar': patch
---

<commit subject, verbatim, prefix and backticks included>

<1–2 paragraphs for the test author: present tense, observable behaviour>
```

- The first line repeats the commit subject **verbatim**. The `checks / commits` job refuses a newly added changeset whose first line is not a commit subject in the PR. An editorial edit to an existing changeset keeps its original first line. Write the changeset first: its first line names only public surface, and the commit takes it as its subject.
- **Each paragraph is one line.** Don't hard-wrap at a column: oxfmt keeps line breaks as written, and the changelog would keep them.
- The prose says what a test observes, in present tense: which step, on which platform and keyboard, and what the run now records or reports. Not the diagnosis, not test names, not PR numbers, not driver internals. Those live in the commit body and the PR description.
- **Say which platforms it applies to.** iOS and Android keep parity, so a change that applies to one platform says so, and says what the other does ("Android is unchanged: Gboard's keydowns never name the key.").
- **API changesets name the exact exported names** and the call that uses them, with a short fenced example when the call shape isn't obvious from one sentence.
- **Call out the upgrade action** when the change shifts something a test asserts on or depends on: exact `events` arrays that gain records ("Update exact object assertions"), a rebuilt page bundle ("Rebuild your page bundle with the updated `thumbjar/page`"), a key map rebuilt once on the next run, a new `thumbjar setup ios` step to rerun.
- **Back claims with the case.** A performance fix gives before and after numbers and the workload measured. A fix that depends on page content or test code shows the smallest page or chain that failed and the call, checked against the old and the new code. A fix that depends on actions names the exact steps and text.
- Name what stays a fault or a refusal, when a reader would otherwise assume the new behaviour covers it ("A missing word in a visible row or a missing candidate on iOS remains a fault.").
- Secondary behaviour changes in the same release are named in a plain sentence in the paragraph, never behind a label such as "Also changed:".
- Banned in changeset prose: "delta" (write "change"), "rides along", em dashes, semicolons, bold run-in labels ("**Note**: ..."), and minds for mechanisms (pages, drivers and keyboards don't see or know: say what is recorded or sent).
- Never name people, tickets, internal decision records or who decided.
- Small self-explanatory changes can be **subject-only**.

## Exemplars (real, from the repo history)

### patch: a fix with the case it fixes

```md
---
'thumbjar': patch
---

fix: tap the iOS space key by position when committing a compose step

`commit: 'space'` now taps the center of the space key on the live keyboard, even when its name is a blank on iPad or `次候補` during Romaji conversion. The step still records `space` and taps Return only if the composition stays open.
```

Why it's good: names the step option a test uses, the cases it now handles in the user's terms, and the behaviour that deliberately stayed.

### patch: a fix with an upgrade consequence

```md
---
'thumbjar': patch
---

fix: keep the emoji keyboard enabled across iOS simulator reboots

iOS runs now enable the emoji keyboard after the text keyboards, so the keyboard's bottom row is the same on every boot and the cached key map keeps matching. A booted simulator without emoji is reseeded once, and preparation fails if iOS drops emoji after boot. The next iOS run rebuilds its cached key map once.
```

Why it's good: the observable effect first, the new failure mode next, and the one-time cost a user will see on upgrade last.

### minor: new API that changes what tests see

```md
---
'thumbjar': minor
---

feat: record keyup and the code and repeat of key events on the page

Rebuild your page bundle with the updated `thumbjar/page`. `Run.events`, `Run.steps[].events` and failure summaries now include `keyup` events observed on the field. Exact event arrays and counts can change, including larger event counts in diagnostic taps.

Both `keydown` and `keyup` records include the browser's `code` and `repeat`. Update exact object assertions even if you only check `keydown`. thumbjar does not pair events or wait for a release.
```

Why it's good: the upgrade action comes first because every user needs it, the exact fields are named, and the last sentence says what thumbjar deliberately does not do.

### minor: a narrow helper with its limits

```md
---
'thumbjar': minor
---

feat: let a test expect Gboard's conversion row to disappear

Use `expectConversionRowGone(context)` from `thumbjar/vitest` in a `test.fails` test on Android. It matches only when the conversion row is no longer shown for a Japanese reading that the page still records as composing. A missing word in a visible row or a missing candidate on iOS remains a fault. A `conversion-row-gone` call that no test expects fails the file in every test.
```

Why it's good: where it comes from and where it goes, exactly when it matches, what it does not cover, and what happens when no test declares it.

## Several pending changesets in one release

Pending changesets are ordinary files on `main` until a Version Packages PR consumes them.

- **A changeset must be true of the release, not just its PR.** Before pushing, read the other pending changesets in `.changeset/`. If another one changes the same step, flag or output, make sure the two don't contradict each other.
- **A follow-up that completes a pending change amends its changeset** instead of adding a sibling.
- **Upgrade advice addresses a pattern real tests use.** Drop instructions written for a reader nobody can name.

## Anti-patterns

- A first line paraphrasing instead of mirroring the commit subject.
- Diagnosis prose ("`keyboardsFor` dropped the emoji entry …"). The reader needs what changed for their tests, not where the bug was.
- Referencing tests, PR numbers, probes, CI runs or tickets.
- A changeset for an e2e, CI or site change "just in case".
- Bumping minor for a fix because it "feels big". Size isn't semver.

## The canon

Past changesets accumulate in `CHANGELOG.md`. The 2.x entries are the reference set.
