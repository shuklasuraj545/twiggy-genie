import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, isTextUIPart } from 'ai';
import { useMemo, useRef } from 'react';
import { logout, type UserProfile } from '../api';
import { CartPanel } from '../components/CartPanel';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { useCart } from '../hooks/useCart';

export function Chat({
  user,
  onOpenProfile,
  onLogout,
}: {
  user: UserProfile;
  onOpenProfile: () => void;
  onLogout: () => void;
}) {
  const convIdRef = useRef<string | undefined>(undefined);
  const { cart, refresh, setQuantity } = useCart(true);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chat',
        credentials: 'include',
        prepareSendMessagesRequest: ({ messages }) => {
          const last = messages[messages.length - 1];
          const text =
            last?.parts
              .filter(isTextUIPart)
              .map((p) => p.text)
              .join('') ?? '';
          return {
            body: {
              ...(convIdRef.current ? { conversationId: convIdRef.current } : {}),
              message: text,
            },
          };
        },
        fetch: async (input, init) => {
          const res = await fetch(input, init);
          const cid = res.headers.get('x-conversation-id');
          if (cid) convIdRef.current = cid;
          return res;
        },
      }),
    [],
  );

  const { messages, sendMessage, status, error } = useChat({
    transport,
    onFinish: () => {
      void refresh();
    },
  });

  const busy = status === 'submitted' || status === 'streaming';

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-stone-200 bg-white px-4 py-3 flex items-center justify-between">
        <div>
          <span className="font-bold text-stone-900">Twiggy Genie</span>
          <span className="ml-3 text-xs text-stone-500">
            {user.city} · {user.diet}
            {user.allergens.length > 0 ? ` · no ${user.allergens.join(', ')}` : ''} · budget ₹{user.budget}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenProfile}
            className="text-xs font-medium text-stone-700 hover:text-stone-900"
          >
            Profile
          </button>
          <button
            type="button"
            onClick={() => void logout().then(onLogout)}
            className="text-xs text-stone-600 hover:text-stone-900"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 flex flex-col rounded-xl border border-stone-200 bg-stone-50/60 overflow-hidden">
          <div className="flex-1 p-4 overflow-y-auto max-h-[70vh]">
            <MessageList messages={messages} />
            {error && (
              <div className="mt-3 rounded-lg bg-red-50 text-red-700 text-xs p-2.5">
                {error.message}
              </div>
            )}
          </div>
          <div className="border-t border-stone-200 bg-white p-3">
            <Composer
              disabled={busy}
              onSend={(text) => {
                void sendMessage({ text });
              }}
            />
          </div>
        </section>

        <div>
          <CartPanel
            cart={cart}
            onSetQuantity={(id, qty) => {
              void setQuantity(id, qty);
            }}
          />
        </div>
      </main>
    </div>
  );
}
