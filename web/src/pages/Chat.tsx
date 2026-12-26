import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, isTextUIPart } from 'ai';
import { useMemo, useRef, useState } from 'react';
import { logout, type UserProfile } from '../api';
import { CartPanel } from '../components/CartPanel';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { formatOrderStatus, OrderTracker } from '../components/OrderTracker';
import { useCart } from '../hooks/useCart';
import { useOrderStream } from '../hooks/useOrderStream';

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
  const { orders, statusMessages, streamError } = useOrderStream(true);
  const [showCartOverride, setShowCartOverride] = useState(false);
  const latestOrder = orders[0] ?? null;
  const showTracker = latestOrder !== null && !showCartOverride;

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
          <div className="flex-1 p-4 overflow-y-auto max-h-[70vh] space-y-3">
            <MessageList messages={messages} />
            {statusMessages.length > 0 && (
              <div className="space-y-2 border-t border-stone-200/80 pt-3">
                {statusMessages.map((sm) => (
                  <div
                    key={sm.key}
                    className="rounded-xl border border-orange-200 bg-orange-50/70 px-3 py-2 text-xs text-orange-950 flex items-center justify-between gap-2"
                  >
                    <span>
                      Order update from <strong>{sm.restaurant_name}</strong>:{' '}
                      <strong>{formatOrderStatus(sm.status)}</strong>
                    </span>
                    <span className="text-[10px] text-orange-700 shrink-0">
                      {new Date(sm.at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {streamError && (
              <div className="rounded-lg bg-amber-50 text-amber-800 text-xs p-2">{streamError}</div>
            )}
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

        <div className="space-y-3">
          {showTracker && latestOrder ? (
            <OrderTracker
              order={latestOrder}
              onNewOrder={() => {
                setShowCartOverride(true);
              }}
            />
          ) : (
            <>
              <CartPanel
                cart={cart}
                onSetQuantity={(id, qty) => {
                  void setQuantity(id, qty);
                }}
              />
              {latestOrder && (
                <button
                  type="button"
                  onClick={() => setShowCartOverride(false)}
                  className="w-full rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  View active order ({formatOrderStatus(latestOrder.status)})
                </button>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
