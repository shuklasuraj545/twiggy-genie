import { isTextUIPart, type UIMessage } from 'ai';
import { SafeMarkdown } from './SafeMarkdown';
import { ToolTrace } from './ToolTrace';

export function MessageList({ messages }: { messages: UIMessage[] }) {
  if (messages.length === 0) {
    return (
      <div className="text-center py-12 text-stone-500 text-sm">
        Ask Genie for food in your city — e.g. &ldquo;order something spicy under 300, no peanuts&rdquo;.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {messages.map((m) => {
        const isUser = m.role === 'user';
        const text = m.parts
          .filter(isTextUIPart)
          .map((p) => p.text)
          .join('');
        return (
          <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
                isUser
                  ? 'bg-orange-600 text-white'
                  : 'bg-white border border-stone-200 text-stone-900'
              }`}
            >
              {isUser ? <div>{text}</div> : <SafeMarkdown text={text} />}
              {!isUser && <ToolTrace parts={m.parts} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
