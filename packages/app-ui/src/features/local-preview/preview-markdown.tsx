import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeSharedHighlight } from '@/features/messages/model/rehype-shared-highlight';

/** A file is outside the chat markup and cannot load images into Ateam's session. */
export function PreviewMarkdown({ text }: { text: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSharedHighlight]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children }) => <span>{children}</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
