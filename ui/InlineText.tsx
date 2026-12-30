import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ChatWebLink } from './ChatWebLink'

const components: Components = {
  a: ({ href, children }) => <ChatWebLink url={href ?? ''}>{children}</ChatWebLink>,
}

/** One line an agent wrote, with its links and code. Anything bigger keeps only its words. */
export function InlineText({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      allowedElements={['a', 'code', 'strong', 'em', 'del']}
      unwrapDisallowed
      components={components}
    >
      {text}
    </Markdown>
  )
}
