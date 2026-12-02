# thumbjar demo: Portable Text Editor on Gboard

A minimal Portable Text Editor page (`src/pte.tsx`) with Markdown shortcuts, typed on Gboard in an Android emulator.

```sh
cd demo && npm install && npx thumbjar setup && npm run build
npx thumbjar run tests/pte.en.test.ts
npx thumbjar run tests/pte.ja.test.ts
```

## Before you start

- Node 24 or later and pnpm. `npm install` also installs and builds thumbjar at the repository root, which the demo links to.
- Java 17 or later.
- The Android SDK command-line tools, `sdkmanager` and `avdmanager`.

`npx thumbjar setup` checks for Java and the command-line tools and says what is missing and how to install it. It then installs the emulator and an Android system image (about 1.5 GB) and creates the `thumbjar` AVD. Run it again to check: it skips what is already there. It also prints the line to add to your `PATH` when `adb` or `emulator` is not on it. See [docs/host.md](../docs/host.md).

`npx thumbjar run` boots the `thumbjar` AVD in a window when no emulator is running, and closes it when the tests end. To keep one running between files, start it yourself first (`emulator -avd thumbjar`); `run` then reuses it.

## The scenarios

`tests/pte.en.test.ts`, on Gboard's English layout:

1. `# ` and a word makes an h1 heading.
2. `- ` and a word makes a bullet list item.
3. `**bold**` makes the word bold.
4. Typing a word after a link at the end of a paragraph. No expected answer: where the word lands is the result.
5. Enter in the middle of `helloworld` gives `hello` and `world`.
6. Backspacing twice after bold in `plain bold plain` gives `plain bo plain`.
7. `teh` and Space. No expected answer: what autocorrect does is the result.

`tests/pte.ja.test.ts`, on Gboard's Japanese layout: `kyou` converted to 今日 twice in an empty field, and once after `x`.

Scenarios 1 and 3 type `#` and `*`. Until thumbjar can type those characters, `run` skips the two with a note saying so.

## Results

Everything goes to `out/`:

- `results.jsonl`: one line per scenario, with the text, the editor's blocks (style, list item, marks) and each step.
- `verdict.json`: each scenario's outcome and the first step that went wrong.
- Screenshots, and logs of what preparation and the tests did.

A failed scenario is a finding about the editor, not a broken setup.

## Japanese

For `ja`, preparation waits for Gboard to download its Japanese dictionary on the emulator. On macOS that download may need a proxy for QUIC (see [docs/host.md](../docs/host.md)). If preparation fails on the dictionary, close the emulator and run again, so it boots fresh.

## Larger text

`page/pte.html?big=1` shows the editor with a larger font and a heading with the editor's version, for showing the page by hand.
