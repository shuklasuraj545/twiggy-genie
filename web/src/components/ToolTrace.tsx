import { useState } from 'react';
import { getToolName, isToolUIPart, type UIMessage } from 'ai';

export function ToolTrace({ parts }: { parts: UIMessage['parts'] }) {
  const [open, setOpen] = useState(false);
  const toolParts = parts.filter(isToolUIPart);
  if (toolParts.length === 0) return null;

  return (
    <div className="mt-2 border-t border-stone-200/80 pt-1.5 text-xs">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-stone-500 hover:text-stone-800 font-medium"
      >
        {open ? '▾' : '▸'} Tool trace ({toolParts.length})
      </button>
      {open && (
        <div className="mt-1.5 space-y-1.5">
          {toolParts.map((part, idx) => {
            const name = getToolName(part);
            return (
              <div key={idx} className="rounded bg-stone-100 p-2 font-mono text-[11px] overflow-x-auto">
                <div className="flex items-center justify-between gap-2 font-semibold text-stone-700">
                  <span>{name}</span>
                  <span className="text-stone-500">{part.state}</span>
                </div>
                {'input' in part && part.input !== undefined && (
                  <pre className="mt-1 text-stone-600 whitespace-pre-wrap">
                    {JSON.stringify(part.input, null, 2)}
                  </pre>
                )}
                {'errorText' in part && part.errorText && (
                  <div className="mt-1 text-red-600">{part.errorText}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
