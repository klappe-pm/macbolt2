import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Text an agent wrote, laid out. HTML in it is dropped, pictures are named and never fetched, and links
 * are shown with their address but not followed: the text comes from a transcript, not from the operator.
 */
export function Prose({ text }: { text: string }) {
  return (
    <div className="prose-bolt min-w-0 text-sm break-words">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => (
            <span className="underline decoration-hair underline-offset-2" title={href}>
              {children}
            </span>
          ),
          img: ({ alt }) => <span className="text-mute">[picture{alt ? `: ${alt}` : ""}]</span>,
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
