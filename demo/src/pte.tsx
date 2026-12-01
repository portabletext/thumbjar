// A minimal Portable Text Editor, wired to `recordInput` the way portabletext/editor's own Android page
// (packages/editor/android/page/editor.tsx on `next`) does, with a `strong` decorator rendered as
// `<strong>`.
import {
  defineDecorator,
  defineSchema,
  EditorProvider,
  PortableTextEditable,
  useEditor,
  type RenderPlaceholderFunction,
} from '@portabletext/editor'
import {NodePlugin} from '@portabletext/editor/plugins'
import {
  blockOffsetToSpanSelectionPoint,
  getTextBlockText,
  isTextBlock,
} from '@portabletext/editor/utils'
import {useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {recordInput} from 'thumbjar/page'
import {big, fontSize, heading} from './big.ts'
import {caretOffset, initialRuns, locate, settle} from './seed.ts'

const schemaDefinition = defineSchema({
  styles: [{name: 'normal'}],
  decorators: [{name: 'strong'}],
})

const nodes = [
  defineDecorator({
    type: 'strong',
    render: ({children}) => <strong>{children}</strong>,
  }),
]

// Deterministic keys, like the editor's own page uses `createTestKeyGenerator`.
let keyCount = 0
const keyGenerator = () => `k${keyCount++}`

// `placeholder=1` passes `renderPlaceholder` exactly as portabletext/editor's playground does
// (apps/playground/src/editor.tsx), so its `Type something` span renders in the empty block.
// `initial=none` starts the editor without `initialValue`, as the playground's editors start with an
// undefined value, instead of with one empty block.
const params = new URLSearchParams(location.search)
const placeholder = params.get('placeholder') === '1'
const noInitialValue = params.get('initial') === 'none'

const renderPlaceholder: RenderPlaceholderFunction = () => (
  <span className="text-gray-400 dark:text-gray-500">Type something</span>
)

const initialValue = [
  {
    _type: 'block',
    _key: keyGenerator(),
    style: 'normal',
    markDefs: [],
    children: initialRuns().map(({text, bold}) => ({
      _type: 'span',
      _key: keyGenerator(),
      text,
      marks: bold ? ['strong'] : [],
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
          // `backward` lands an offset on a span boundary at the end of the earlier span, as the Slate page does.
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
              ?.querySelectorAll('[data-pt-text], [data-pt-zero-width]') ??
              []),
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
      initialConfig={
        noInitialValue
          ? {schemaDefinition, keyGenerator}
          : {schemaDefinition, initialValue, keyGenerator}
      }
    >
      <NodePlugin nodes={nodes} />
      <Probe />
      {big ? <h1 style={{fontSize: 28}}>{heading('pte')}</h1> : null}
      <PortableTextEditable
        style={{border: '1px solid #888', minHeight: '3em', fontSize}}
        {...(placeholder ? {renderPlaceholder} : {})}
      />
    </EditorProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
