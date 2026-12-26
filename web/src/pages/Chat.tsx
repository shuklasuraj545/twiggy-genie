import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, isTextUIPart, type UIMessage } from 'ai';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchConversation,
  logout,
  type SavedMessage,
  type UserProfile,
} from '../api';
import { CartPanel } from '../components/CartPanel';
import { Composer } from '../components/Composer';
import { formatOrderStatus, OrderTracker } from '../components/OrderTracker';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { ToolTrace } from '../components/ToolTrace';
import { useCart } from '../hooks/useCart';
import { useOrderStream } from '../hooks/useOrderStream';

function extractTextFromSavedParts(parts: unknown): string {
  if (!parts || typeof parts !== 'object') return '';
  const content = (parts as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p): p is { type: string; text: string } => {
        return (
          Boolean(p) &&
          typeof p === 'object' &&
          (p as { type?: unknown }).type === 'text' &&
          typeof (p as { text?: unknown }).text === 'string'
        );
      })
      .map((p) => p.text)
      .join('');
  }
  return '';
}

function savedToUIMessages(rows: SavedMessage[]): {
  uiMessages: UIMessage[];
  timestamps: Map<string, number>;
} {
  const uiMessages: UIMessage[] = [];
  const timestamps = new Map<string, number>();

  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    const text = extractTextFromSavedParts(row.parts).trim();
    if (!text) continue;
    uiMessages.push({
      id: row.id,
      role: row.role,
      parts: [{ type: 'text', text }],
    });
    timestamps.set(row.id, new Date(row.createdAt).getTime());
  }

  return { uiMessages, timestamps };
}

export function Chat({
  user,
  onOpenProfile,
  onLogout,
}: {
  user: UserProfile;
  onOpenProfile: () => void;
  onLogout: () => void;
}) {
  const convStorageKey = `twiggy_conv_${user.id}`;
  const chatStartStorageKey = `twiggy_chat_start_${user.id}`;
  const convIdRef = useRef<string | undefined>(
    typeof window !== 'undefined'
      ? (window.localStorage.getItem(convStorageKey) ?? undefined)
      : undefined,
  );
  const [chatStartedAt, setChatStartedAt] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    const raw = window.localStorage.getItem(chatStartStorageKey);
    return raw ? Number(raw) : 0;
  });
  const messageTimesRef = useRef<Map<string, number>>(new Map());

  const { cart, refresh, setQuantity } = useCart(true);
  const { orders, statusMessages, streamError } = useOrderStream(true);
  const [showCartOverride, setShowCartOverride] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(Boolean(convIdRef.current));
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
          if (cid) {
            convIdRef.current = cid;
            window.localStorage.setItem(convStorageKey, cid);
          }
          return res;
        },
      }),
    [convStorageKey],
  );

  const { messages, setMessages, sendMessage, status, error } = useChat({
    transport,
    onFinish: () => {
      void refresh();
    },
  });

  useEffect(() => {
    const savedId = window.localStorage.getItem(convStorageKey);
    if (!savedId) {
      setHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    void fetchConversation(savedId)
      .then((data) => {
        if (cancelled) return;
        if (!data) {
          window.localStorage.removeItem(convStorageKey);
          convIdRef.current = undefined;
          return;
        }
        const { uiMessages, timestamps } = savedToUIMessages(data.messages);
        messageTimesRef.current = timestamps;
        convIdRef.current = data.conversation.id;
        setMessages(uiMessages);
      })
      .catch(() => {
        // Keep UI usable even if history fetch fails
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [convStorageKey, setMessages]);

  const timeline = useMemo(() => {
    const now = Date.now();
    const items: Array<
      | { kind: 'chat'; key: string; ts: number; msg: UIMessage }
      | {
          kind: 'status';
          key: string;
          ts: number;
          restaurant_name: string;
          status: string;
          at: string;
        }
    > = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!;
      let ts = messageTimesRef.current.get(msg.id);
      if (ts === undefined) {
        ts = now + i;
        messageTimesRef.current.set(msg.id, ts);
      }
      items.push({ kind: 'chat', key: `msg:${msg.id}`, ts, msg });
    }

    const visibleOrderIds = new Set(
      orders
        .filter((o) => {
          const isActive = o.status !== 'DELIVERED' && o.status !== 'CANCELLED';
          const placedInThisChat =
            chatStartedAt === 0 || new Date(o.placed_at).getTime() >= chatStartedAt;
          return isActive || placedInThisChat;
        })
        .map((o) => o.order_id),
    );

    for (const sm of statusMessages) {
      if (!visibleOrderIds.has(sm.order_id)) continue;
      items.push({
        kind: 'status',
        key: `status:${sm.key}`,
        ts: new Date(sm.at).getTime(),
        restaurant_name: sm.restaurant_name,
        status: sm.status,
        at: sm.at,
      });
    }

    items.sort((a, b) => a.ts - b.ts);
    return items;
  }, [messages, orders, statusMessages, chatStartedAt]);

  function handleNewChat() {
    const now = Date.now();
    window.localStorage.removeItem(convStorageKey);
    window.localStorage.setItem(chatStartStorageKey, String(now));
    setChatStartedAt(now);
    convIdRef.current = undefined;
    messageTimesRef.current.clear();
    setMessages([]);
  }

  function handleSignOut() {
    window.localStorage.removeItem(convStorageKey);
    window.localStorage.removeItem(chatStartStorageKey);
    convIdRef.current = undefined;
    messageTimesRef.current.clear();
    void logout().then(onLogout);
  }

  const busy = status === 'submitted' || status === 'streaming';

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-stone-200 bg-white px-4 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0 truncate">
          <span className="font-bold text-stone-900">Twiggy Genie</span>
          <span className="ml-3 text-xs text-stone-500">
            {user.city} · {user.diet}
            {user.allergens.length > 0 ? ` · no ${user.allergens.join(', ')}` : ''} · budget ₹
            {user.budget}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleNewChat}
            className="text-xs font-medium text-orange-700 hover:text-orange-900"
          >
            New chat
          </button>
          <button
            type="button"
            onClick={onOpenProfile}
            className="text-xs font-medium text-stone-700 hover:text-stone-900"
          >
            Profile
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="text-xs text-stone-600 hover:text-stone-900"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 flex flex-col rounded-xl border border-stone-200 bg-stone-50/60 overflow-hidden">
          <div className="flex-1 p-4 overflow-y-auto max-h-[70vh] space-y-3">
            {historyLoading ? (
              <div className="text-center py-12 text-stone-400 text-sm">Loading chat history…</div>
            ) : timeline.length === 0 ? (
              <div className="text-center py-12 text-stone-500 text-sm">
                Ask Genie for food in your city — e.g. &ldquo;order something spicy under 300, no
                peanuts&rdquo;.
              </div>
            ) : (
              timeline.map((item) => {
                if (item.kind === 'status') {
                  return (
                    <div
                      key={item.key}
                      className="rounded-xl border border-orange-200 bg-orange-50/70 px-3 py-2 text-xs text-orange-950 flex items-center justify-between gap-2"
                    >
                      <span>
                        Order update from <strong>{item.restaurant_name}</strong>:{' '}
                        <strong>{formatOrderStatus(item.status)}</strong>
                      </span>
                      <span className="text-[10px] text-orange-700 shrink-0">
                        {new Date(item.at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                  );
                }

                const m = item.msg;
                const isUser = m.role === 'user';
                const text = m.parts
                  .filter(isTextUIPart)
                  .map((p) => p.text)
                  .join('');
                return (
                  <div key={item.key} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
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
              })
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
