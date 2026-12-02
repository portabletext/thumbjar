// A minimal Portable Text Editor with Markdown shortcuts (`# ` heading, `- ` bullet list, `**bold**`),
// wired to `recordInput` the way portabletext/editor's own Android page
// (packages/editor/android/page/editor.tsx on `next`) does. `getState` returns the editor value, which the
// scenarios read block styles, list items and marks from (`value.ts`).
import {
  defineAnnotation,
  defineDecorator,
  defineSchema,
  defineTextBlock,
  EditorProvider,
  PortableTextEditable,
  useEditor,
} from '@portabletext/editor'
import {NodePlugin} from '@portabletext/editor/plugins'
import {
  blockOffsetToSpanSelectionPoint,
  getTextBlockText,
  isTextBlock,
} from '@portabletext/editor/utils'
import {MarkdownShortcutsPlugin} from '@portabletext/plugin-markdown-shortcuts'
import {useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {recordInput} from 'thumbjar/page'
import {big, fontSize, heading} from './big.ts'
import {caretOffset, initialRuns, locate, MARK_DEFS, settle} from './seed.ts'

const schemaDefinition = defineSchema({
  styles: [{name: 'normal'}, {name: 'h1'}],
  lists: [{name: 'bullet'}],
  decorators: [{name: 'strong'}],
  annotations: [{name: 'link', fields: [{name: 'href', type: 'string'}]}],
})

const nodes = [
  defineTextBlock({
    type: 'block',
    render: ({attributes, children, node}) =>
      node.style === 'h1' ? (
        <h1 {...attributes} style={{margin: 0}}>
          {children}
        </h1>
      ) : node.listItem === 'bullet' ? (
        <div
          {...attributes}
          style={{display: 'list-item', marginLeft: '1.5em'}}
        >
          {children}
        </div>
      ) : (
        <div {...attributes}>{children}</div>
      ),
  }),
  defineDecorator({
    type: 'strong',
    render: ({children}) => <strong>{children}</strong>,
  }),
  // Styled as a link rather than an `<a>`, so a tap on it never follows it.
  defineAnnotation({
    type: 'link',
    render: ({children}) => (
      <span style={{color: '#06c', textDecoration: 'underline'}}>
        {children}
      </span>
    ),
  }),
]

// Deterministic keys, like the editor's own page uses `createTestKeyGenerator`.
let keyCount = 0
const keyGenerator = () => `k${keyCount++}`

const initialValue = [
  {
    _type: 'block',
    _key: keyGenerator(),
    style: 'normal',
    markDefs: MARK_DEFS.filter((def) =>
      initialRuns().some((run) => run.marks.includes(def._key)),
    ),
    children: initialRuns().map(({text, marks}) => ({
      _type: 'span',
      _key: keyGenerator(),
      text,
      marks,
    })),
  },
]

function Probe() {
  const editor = useEditor()
  useEffect(() => {
    recordInput({
      getState: () => {
        const {context} = editor.getSnapshot()
        return {value: context.value, selection: context.selection}
      },
      getText: () => {
        const {context} = editor.getSnapshot()
        return (context.value ?? [])
          .map((block) =>
            isTextBlock(context, block) ? getTextBlockText(block) : '',
          )
          .join('\n')
      },
      actions: {
        caret: async (args) => {
          const offset = caretOffset(args)
          const snapshot = editor.getSnapshot()
          const first = snapshot.context.value[0]
          if (!first || !isTextBlock(snapshot.context, first)) {
            throw new Error('No first text block')
          }
          // `backward` lands an offset on a span boundary at the end of the earlier span: offset 9 of the link seed
          // sits at the end of the link.
          const point = blockOffsetToSpanSelectionPoint({
            snapshot,
            blockOffset: {path: [{_key: first._key}], offset},
            direction: 'backward',
          })
          if (!point) {
            throw new Error(`No span point at offset ${offset}`)
          }
          // The driver taps the field before this step, so the editor already has focus, and on Android
          // Chrome a `select` event sent then leaves the caret where the tap put it. Setting the DOM
          // selection is what a tap does, and the editor syncs its own selection from it.
          // The page has no decorations, so each span renders as one leaf: text, or zero-width when empty.
          const leaves = [
            ...(document
              .querySelector('[data-pt-block]')
              ?.querySelectorAll('[data-pt-text], [data-pt-zero-width]') ?? []),
          ]
          if (leaves.length !== first.children.length) {
            throw new Error(
              `The first block has ${first.children.length} spans but ${leaves.length} leaves`,
            )
          }
          const at = locate(
            first.children.map((child) =>
              typeof child.text === 'string' ? child.text.length : 0,
            ),
            offset,
          )
          const leaf = leaves[at.index]!
          const range = document.createRange()
          if (leaf.hasAttribute('data-pt-zero-width')) {
            range.setStart(leaf, 0)
          } else if (leaf.firstChild) {
            range.setStart(leaf.firstChild, at.offset)
          } else {
            throw new Error(`The leaf at offset ${offset} has no text node`)
          }
          range.collapse(true)
          const selection = getSelection()
          if (!selection) {
            throw new Error('No DOM selection')
          }
          selection.removeAllRanges()
          selection.addRange(range)
          // The editor throttles syncing the DOM selection, so wait for it rather than a fixed number of frames.
          const deadline = performance.now() + 1000
          for (;;) {
            await settle()
            const focus = editor.getSnapshot().context.selection?.focus
            if (
              JSON.stringify(focus?.path) === JSON.stringify(point.path) &&
              focus?.offset === point.offset
            ) {
              return
            }
            if (performance.now() > deadline) {
              throw new Error(
                `Caret should be at ${JSON.stringify(point)}, editor has ${JSON.stringify(focus)}`,
              )
            }
          }
        },
      },
    })
  }, [editor])
  return null
}

function App() {
  return (
    <EditorProvider
      initialConfig={{schemaDefinition, initialValue, keyGenerator}}
    >
      <NodePlugin nodes={nodes} />
      <MarkdownShortcutsPlugin
        boldDecorator={({context}) =>
          context.schema.decorators.find((d) => d.name === 'strong')?.name
        }
        defaultStyle={({context}) =>
          context.schema.styles.find((s) => s.name === 'normal')?.name
        }
        headingStyle={({context, props}) =>
          context.schema.styles.find((s) => s.name === `h${props.level}`)?.name
        }
        unorderedList={({context}) =>
          context.schema.lists.find((l) => l.name === 'bullet')?.name
        }
      />
      <Probe />
      {big ? <h1 style={{fontSize: 28}}>{heading()}</h1> : null}
      <PortableTextEditable
        style={{border: '1px solid #888', minHeight: '3em', fontSize}}
      />
    </EditorProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
