---
name: pr-descriptions
description: How to write pull request descriptions for thumbjar. Use whenever opening or editing a PR here. Covers the prose shape (no headings, code examples for new API), honesty about platform coverage and device evidence, and length that scales with the diff's blast radius, with exemplars.
---

# Writing thumbjar PR descriptions

## Process

- **Before `gh pr create`, run the static checks CI runs**, from the worktree being pushed: `pnpm check:format`, `pnpm check:lint`, `pnpm check:types`, `pnpm check:knip`, `pnpm check:fallow`, and `pnpm test:unit` for the affected files (`pnpm test:unit src/<area>`). Run `pnpm build` before unit tests, since some of them inspect or load `dist/` (`src/process.test.ts` and the package tests in `src/vitest/`), and a stale build tests old code.
- **Let device CI run the devices.** The `device` workflow runs every Android and iOS row on the PR. Push to the draft and read the rows rather than booting emulators or simulators locally, unless iterating on a failing device test is faster.
- **Open as a draft** (`gh pr create --draft`). A maintainer marks it ready and merges, so don't run `gh pr merge`. The title is the main commit subject (conventional format).
- Use `--body-file`, never a heredoc with backticks inside `$( )`.
- There is no PR template. The body is prose, not a form to fill in.
- **The description stands on its own.** No ticket IDs, no names of people or who decided, no links to internal discussions, no "a user reported". Describe the observable failure or need itself ("every iPad run of a compose step with `commit: 'space'` failed after typing"). Reference another PR only by number and only when the reader can't follow without it.
- **Compare with Bugbot's summary.** Bugbot appends an overview of the diff. Read it once it lands: if it explains the change more clearly than the body, or surfaces a behaviour change the body leaves out, rewrite the body. The body should never be the weaker of the two.

## Shape

- **Prose, no headings.** No `## Why`, `## Behaviour`, `## Tests` or `## Change`. The body is a few plain paragraphs: what a test or run hit, why it happened in code terms, what the change does, and any caveat. A small fix is two or three short paragraphs. A feature earns more paragraphs, not sections.
- **Open with the observable pain**: the step, platform and keyboard, and what the run reported (the error, the outcome in `verdict.json`, the wrong `selectionAfter`). For CI or internal PRs, the problem that makes the change necessary. Never open with "This PR".
- **Don't paste the changeset.** The changeset is the sentence for the changelog. The body says the same thing in its own words, with the example and mechanism a changeset leaves out.
- **A code example for new or changed API**: the `jar(context)` chain, the `thumbjar/vitest` call, the CLI invocation, or the `calls.jsonl`/`verdict.json` shape a test reads.
- **Prose over bullets.** Each design decision gets a sentence or a paragraph carrying its reason. A short list is acceptable only for genuinely parallel items.
- **No test inventory.** Tests appear in the narrative next to the claim they pin: "the `ja-JP` e2e suite pins both sides", "a unit test replays the real iPad keyboard source and fails on the old walk".
- No boilerplate self-assessment ("no changeset needed", "no breaking changes") that restates the diff. Explain a consequence that isn't obvious, or leave it out.
- No generated-by footers, no emoji, no "Patch." or "Release: minor." lines (the changeset carries the bump).

## Honesty

- **Platform coverage is explicit.** Say what happens on Android and on iOS, and which keyboards (Gboard `en-US`, `ja-JP`, the iOS keyboard, iPad) were exercised. A change that applies to one platform says what the other does.
- **Device evidence says where it came from**: which CI rows ran the new scenario, or that only unit tests cover it and why ("no device row can produce this, so the replay test uses a recorded keyboard source"). Never claim device coverage a row didn't run.
- **Flake fixes name the measured cause** and the numbers, with what was measured and how often ("16 of 98 attempts failed", "30–112 s on 7 of 8 boots"). A retry or a longer deadline alone is not an explanation. When the fix uses one, say the condition that allows it, its bound, and the evidence that it addresses the failure.
- **Performance claims carry their method**: before and after numbers, the environment (CI runner or local machine, device image), how many runs, and what was timed.
- Volunteer behaviour changes, even narrow ones: a new refusal, an outcome that moves from `driver fault` to `failed`, an `events` array that gains records, a cache rebuilt once.
- Say what is not covered: a case deliberately left a fault, a platform without the behaviour, a path no test exercises.
- **Name the mechanism, not a mind.** Pages, drivers and keyboards don't see, know or want. Say what is recorded, sent, read or tapped, and under which condition.

## Length: the budget

- **The body scales with the blast radius of the diff, not the length of the investigation.** A fix is two or three short paragraphs, about 150 words: the case, the mechanism, one caveat. A new API is about 200 words with its example. More is earned only by changes that touch every run (startup order, setup, the outcome model).
- **A trivial diff earns two sentences.**
- **The investigation stays out.** Probes, scratch runs, review rounds and how the cause was found live where the work is tracked. The body describes the change.
- **When the PR changes, rewrite the body top to bottom.** After any commit lands on, leaves or is reworded on the branch, re-read the whole body against the tip and rewrite it. Never append paragraphs, and never patch only the sentences you remember.
- **One-screen test**: after one screen the reviewer knows what changed, why, and what to scrutinize.

## Exemplar: new API (#168)

This is the exact body of PR #168, still open when this was written, kept as a writing example. Its `expectFailure` helper and `composition-split` state are proposed API, not yet on `main`. The bold line is the PR title.

> **feat: let a test expect a page step to split the composition**
>
> On Android with Gboard `ja-JP`, a page step that changes the DOM around an open reading (wrapping the composing text, or inserting text before it) makes the next letter start a new composition at the end of the old reading. No `compositionend` is recorded for the old reading, and the conversion row lists candidates for the new letter only, so a `.pick()` of the full word finds nothing. The run ended as a driver fault, and a `test.fails` test cannot hold a fault.
>
> The Gboard driver now records this as the call state `composition-split`, a failure that is not retried. A test declares it with the new `expectFailure` helper:
>
> ```ts
> test.fails('wrapping the reading splits it', async (context) => {
>   await expectFailure(context, {kind: 'composition-split'})
>     .page('load', 'foo')
>     .thumb.keys('kyo')
>     .page('wrapComposing')
>     .thumb.keys('u')
>     .pick('今日')
>     .run()
> })
> ```
>
> `expectFailure` also takes `'conversion-row-gone'` and `'page-exception'` (with a `message` RegExp). The `ja-JP` e2e suite pins both sides: this split under `test.fails`, and a control with an empty page step that still picks `今日` in one composition.
>
> Only the full signature counts as a split, and anything short of it stays a fault. iOS does not detect it, so a missing pick there still faults. `expectPageException` and `expectConversionRowGone` behave as before and share one declaration per test with `expectFailure`.

Why it's canonical: opens with the platform, keyboard and the exact failure a test hits, shows the new call, names the e2e that pins it next to the claim, and ends with the limits (what stays a fault, iOS, the old helpers).

## Exemplar: short fix

A rewrite of #166, whose merged body used `## Why`, `## Behaviour` and `## Tests` headings. This is the shape and length to aim for.

> **fix: tap the iOS space key by position when committing a compose step**
>
> On an iPad, every compose step with `commit: 'space'` failed after typing its letters with `name ==[c] "space" still not existing after 5000ms`. The commit looked the space key up by its name, and iOS names that key differently by device and input state: a blank on iPad, `空白` on Romaji keyboards, and `次候補` while a conversion is open.
>
> The commit now taps the center of the single key in the space position on the live keyboard, the same rule the key map already uses to find it. The step still records `space`, and Return is still tapped only when a composition stays open. When no single key sits in that position, the step fails with the keys the keyboard showed, without a fallback to the name.
>
> Unit tests run the blank, `空白`, `次候補` and `space` names against a fake keyboard, and all but `space` fail on the old lookup. The iPad CI row covers the blank name on a device.

Why it's canonical: the failing step and its error first, the cause in one sentence, the new rule with the behaviour that stayed, the refusal case, and evidence stated per platform.

## Anti-patterns

- Headings of any kind, and `## Tests` or `## Changes` inventories above all.
- "This PR fixes …" openings.
- Bullets where each item needed its reason.
- Paths to internal notes, review files or probe artifacts.
- Claiming a device row covered something it didn't run.
- "Delta" (write "change"), "rides along", em dashes, semicolons and bold run-in labels ("**Why.**", "**Not claimed.**") anywhere in the body.
- A trailing "Patch." or "Release: minor." line.
- Appending paragraphs as the PR evolves instead of rewriting the body.
