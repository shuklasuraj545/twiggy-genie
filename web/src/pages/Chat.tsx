import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, isTextUIPart, type UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchConversation,
  logout,
  type Order,
  type PendingConfirmationInfo,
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
import { useSpeech } from '../hooks/useSpeech';
import { buildChatTimeline, type TimelineChatInput } from '../timeline';
import {
  classifySpokenReplyDuringPreview,
  cleanTextForSpeech,
  detectReplySpeechLang,
} from '../voice';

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

function formatUiChatError(err: Error | undefined): string | null {
  if (!err) return null;
  const msg = err.message ?? '';
  if (
    /failed to fetch|networkerror|econnrefused|unexpected end of json|502|503|504|cannot reach/i.test(
      msg,
    )
  ) {
    return 'Cannot reach the server right now. Please make sure the server is running and try again.';
  }
  return msg || 'Something went wrong. Please try again.';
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
    if (typeof window === 'undefined') return Date.now();
    const raw = window.localStorage.getItem(chatStartStorageKey);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    const now = Date.now();
    window.localStorage.setItem(chatStartStorageKey, String(now));
    return now;
  });
  const messageTimesRef = useRef<Map<string, number>>(new Map());

  const [activeTab, setActiveTab] = useState<'cart' | 'orders'>('cart');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmationInfo | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [lastHeard, setLastHeard] = useState<string | null>(null);
  const actionInFlightRef = useRef(false);
  const lastInputWasVoiceRef = useRef(false);
  const sendVoiceMessageRef = useRef<(transcript: string) => void>(() => {});

  const speech = useSpeech((transcript) => {
    sendVoiceMessageRef.current(transcript);
  });

  const handleOrderPlaced = useCallback((order: Order) => {
    setActiveTab('orders');
    setSelectedOrderId(order.order_id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setDrawerOpen(true);
    }
  }, []);

  const { cart, loading: cartLoading, error: cartError, refresh, setQuantity } = useCart(true);
  const { orders, statusMessages, streamError, refreshOrders } = useOrderStream(
    true,
    handleOrderPlaced,
  );
  const [historyLoading, setHistoryLoading] = useState(Boolean(convIdRef.current));

  const syncPendingConfirmation = useCallback(async (cid?: string): Promise<PendingConfirmationInfo | null> => {
    const targetId = cid ?? convIdRef.current;
    if (!targetId) {
      setPendingConfirmation(null);
      return null;
    }
    try {
      const data = await fetchConversation(targetId);
      const next = data?.pendingConfirmation ?? null;
      setPendingConfirmation(next);
      return next;
    } catch {
      // Leave state unchanged on transient error; Retry button lets user refresh safely
      return null;
    }
  }, []);

  const sortedOrders = useMemo(
    () =>
      [...orders].sort(
        (a, b) => new Date(b.placed_at).getTime() - new Date(a.placed_at).getTime(),
      ),
    [orders],
  );
  const selectedOrder =
    selectedOrderId !== null
      ? (sortedOrders.find((o) => o.order_id === selectedOrderId) ?? null)
      : null;
  const activeOrdersCount = useMemo(
    () => sortedOrders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').length,
    [sortedOrders],
  );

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

  const { messages, setMessages, sendMessage, status, error, clearError } = useChat({
    transport,
    onFinish: ({ message }) => {
      actionInFlightRef.current = false;
      void refresh();
      void refreshOrders();
      void syncPendingConfirmation().then(async (latestPending) => {
        const replyText = message.parts
          .filter(isTextUIPart)
          .map((p) => p.text)
          .join('')
          .trim();
        let resolvedPending = latestPending;
        if (
          !resolvedPending &&
          /order preview|step\s+2\s+of\s+2/i.test(replyText)
        ) {
          // Server onFinish writes awaiting_confirmation_id right as the stream ends;
          // retry once briefly so Confirm/Cancel buttons appear reliably.
          await new Promise((r) => window.setTimeout(r, 450));
          resolvedPending = await syncPendingConfirmation();
        }
        if (!lastInputWasVoiceRef.current || !replyText) return;
        const hasPending = resolvedPending !== null;
        const isHighValue = resolvedPending?.required_approvals === 2;
        const stepNumber = resolvedPending ? resolvedPending.approvals + 1 : undefined;
        speech.speak(
          cleanTextForSpeech(replyText, {
            hasPendingPreview: hasPending,
            isHighValue,
            stepNumber,
          }),
          detectReplySpeechLang(replyText),
        );
      });
    },
    onError: () => {
      actionInFlightRef.current = false;
    },
  });

  useEffect(() => {
    if (!pendingConfirmation) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pendingConfirmation]);

  const loadSavedConversation = useCallback(async () => {
    const savedId = window.localStorage.getItem(convStorageKey);
    if (!savedId) {
      setHistoryLoading(false);
      setHistoryError(null);
      setPendingConfirmation(null);
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const data = await fetchConversation(savedId);
      if (!data) {
        window.localStorage.removeItem(convStorageKey);
        convIdRef.current = undefined;
        setPendingConfirmation(null);
        return;
      }
      const { uiMessages, timestamps } = savedToUIMessages(data.messages);
      messageTimesRef.current = timestamps;
      convIdRef.current = data.conversation.id;
      setMessages(uiMessages);
      setPendingConfirmation(data.pendingConfirmation ?? null);
    } catch {
      setHistoryError(
        'Cannot reach the server right now. Please make sure the server is running and try again.',
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [convStorageKey, setMessages]);

  useEffect(() => {
    void loadSavedConversation();
  }, [loadSavedConversation]);

  const timeline = useMemo(() => {
    const now = Date.now();
    const chatItems: TimelineChatInput<UIMessage>[] = [];

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!;
      let ts = messageTimesRef.current.get(msg.id);
      if (ts === undefined) {
        ts = now + i;
        messageTimesRef.current.set(msg.id, ts);
      }
      const text = msg.parts
        .filter(isTextUIPart)
        .map((p) => p.text)
        .join('');
      chatItems.push({ id: msg.id, role: msg.role, text, ts, msg });
    }

    const visibleOrderIds = new Set(
      orders
        .filter((o) => new Date(o.placed_at).getTime() >= chatStartedAt)
        .map((o) => o.order_id),
    );

    return buildChatTimeline({
      chatItems,
      statusMessages,
      visibleOrderIds,
    });
  }, [messages, orders, statusMessages, chatStartedAt]);

  function handleNewChat() {
    const now = Date.now();
    window.localStorage.removeItem(convStorageKey);
    window.localStorage.setItem(chatStartStorageKey, String(now));
    setChatStartedAt(now);
    convIdRef.current = undefined;
    messageTimesRef.current.clear();
    setPendingConfirmation(null);
    setHistoryError(null);
    clearError();
    setMessages([]);
  }

  function handleSignOut() {
    window.localStorage.removeItem(convStorageKey);
    window.localStorage.removeItem(chatStartStorageKey);
    convIdRef.current = undefined;
    messageTimesRef.current.clear();
    setPendingConfirmation(null);
    void logout().then(onLogout);
  }

  const busy = status === 'submitted' || status === 'streaming';
  const pendingExpired =
    pendingConfirmation !== null &&
    nowTick >= new Date(pendingConfirmation.expires_at).getTime();
  const pendingActive = pendingConfirmation !== null && !pendingExpired;
  const lastAssistantMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'assistant') return messages[i]!.id;
    }
    return null;
  }, [messages]);
  const chatErrorText = formatUiChatError(error);
  const cartItemCount = cart.items.reduce((sum, i) => sum + i.quantity, 0);

  function handleConfirmationAction(choice: 'yes' | 'no', fromVoice = false) {
    if (busy || actionInFlightRef.current || !pendingActive) return;
    actionInFlightRef.current = true;
    lastInputWasVoiceRef.current = fromVoice;
    setVoiceNotice(null);
    clearError();
    void sendMessage({ text: choice });
  }

  sendVoiceMessageRef.current = (transcript: string) => {
    setVoiceNotice(null);
    speech.setMicError(null);
    setLastHeard(transcript);
    if (busy) return;

    // ALWAYS block spoken casual approvals ("yes", "ok", "haan", etc.),
    // even if the page does not yet know a preview is waiting.
    const action = classifySpokenReplyDuringPreview(transcript);
    if (action === 'ignore_approval') {
      const reminder = 'To place the order, say "confirm order".';
      setVoiceNotice(reminder);
      speech.speak(reminder);
      return;
    }
    if (action === 'confirm') {
      if (pendingActive) {
        handleConfirmationAction('yes', true);
      } else {
        const msg = 'There is no order preview waiting to confirm right now.';
        setVoiceNotice(msg);
        speech.speak(msg);
      }
      return;
    }
    if (action === 'cancel') {
      if (pendingActive) {
        handleConfirmationAction('no', true);
      } else {
        const msg = 'There is no order preview waiting to cancel right now.';
        setVoiceNotice(msg);
        speech.speak(msg);
      }
      return;
    }
    if (pendingActive) {
      // Unclear spoken message while a preview is waiting: remind clearly what to say.
      const wordCount = transcript.trim().split(/\s+/).filter(Boolean).length;
      const isShortUnclear =
        wordCount <= 2 &&
        !/\d/.test(transcript) &&
        !/\b(?:swap|change|more|less|other|option|spicy|mild|compare|menu|cart)\b/i.test(
          transcript,
        );
      if (isShortUnclear) {
        const reminder = 'To place the order, say "confirm order".';
        setVoiceNotice(reminder);
        speech.speak(reminder);
        return;
      }
    }

    lastInputWasVoiceRef.current = true;
    clearError();
    void sendMessage({ text: transcript });
  };

  function handleSafeRetry() {
    // Safety rule: Retry ONLY reloads state and clears the error.
    // It never sends "yes" or places an order by itself.
    clearError();
    setHistoryError(null);
    void refresh();
    void loadSavedConversation();
  }

  const sidePanelContent = (
    <div className="space-y-3 min-w-0">
      <div
        role="tablist"
        aria-label="Cart and Orders"
        className="flex rounded-xl border border-stone-200 bg-stone-100 p-1 gap-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cart'}
          onClick={() => setActiveTab('cart')}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
            activeTab === 'cart'
              ? 'bg-white text-stone-900 shadow-sm'
              : 'text-stone-600 hover:text-stone-900'
          }`}
        >
          Cart
          {cartItemCount > 0 && (
            <span className="ml-1.5 inline-flex items-center justify-center rounded-full bg-orange-100 text-orange-700 px-1.5 py-0.5 text-[10px] font-semibold">
              {cartItemCount}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'orders'}
          onClick={() => setActiveTab('orders')}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
            activeTab === 'orders'
              ? 'bg-white text-stone-900 shadow-sm'
              : 'text-stone-600 hover:text-stone-900'
          }`}
        >
          Orders
          {activeOrdersCount > 0 ? (
            <span className="ml-1.5 inline-flex items-center justify-center rounded-full bg-orange-600 text-white px-1.5 py-0.5 text-[10px] font-semibold">
              {activeOrdersCount}
            </span>
          ) : sortedOrders.length > 0 ? (
            <span className="ml-1.5 text-[10px] text-stone-400">({sortedOrders.length})</span>
          ) : null}
        </button>
      </div>

      {activeTab === 'cart' ? (
        <CartPanel
          cart={cart}
          loading={cartLoading}
          error={cartError}
          onRetry={() => void refresh()}
          onSetQuantity={(id, qty) => {
            void setQuantity(id, qty);
          }}
        />
      ) : selectedOrder ? (
        <OrderTracker
          order={selectedOrder}
          onBack={() => setSelectedOrderId(null)}
          onNewOrder={() => {
            setSelectedOrderId(null);
            setActiveTab('cart');
          }}
        />
      ) : (
        <aside className="rounded-xl border border-stone-200 bg-white p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-stone-900">Your Orders</h2>
            {sortedOrders.length > 0 && (
              <span className="text-xs text-stone-400">{sortedOrders.length} total</span>
            )}
          </div>

          {sortedOrders.length === 0 ? (
            <p className="text-sm text-stone-500">No orders yet.</p>
          ) : (
            <ul className="divide-y divide-stone-100 max-h-[60vh] overflow-y-auto -mx-2 px-2">
              {sortedOrders.map((order) => (
                <li key={order.order_id} className="py-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedOrderId(order.order_id)}
                    className="w-full text-left rounded-lg p-2 hover:bg-stone-50 transition-colors flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-stone-900 truncate min-w-0">
                        {order.restaurant_name}
                      </span>
                      <span
                        className={`text-[10px] rounded-full px-2 py-0.5 font-medium shrink-0 ${
                          order.status === 'CANCELLED'
                            ? 'bg-red-50 text-red-700'
                            : order.status === 'DELIVERED'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-orange-50 text-orange-700'
                        }`}
                      >
                        {formatOrderStatus(order.status)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-stone-500">
                      <span className="font-medium text-stone-700">₹{order.total}</span>
                      <span className="truncate">
                        {new Date(order.placed_at).toLocaleString([], {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-stone-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="min-w-0 flex-1 truncate">
          <span className="font-bold text-stone-900">Twiggy Genie</span>
          <span className="block sm:inline sm:ml-3 text-xs text-stone-500 truncate">
            {user.city} · {user.diet}
            {user.allergens.length > 0 ? ` · no ${user.allergens.join(', ')}` : ''} · budget ₹
            {user.budget}
          </span>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveTab('cart');
              setDrawerOpen(true);
            }}
            className="lg:hidden rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
          >
            Cart{cartItemCount > 0 ? ` (${cartItemCount})` : ''}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('orders');
              setDrawerOpen(true);
            }}
            className="lg:hidden rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
          >
            Orders{activeOrdersCount > 0 ? ` (${activeOrdersCount})` : ''}
          </button>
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

      <main className="flex-1 max-w-6xl w-full mx-auto p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 flex flex-col rounded-xl border border-stone-200 bg-stone-50/60 overflow-hidden">
          <div className="flex-1 p-3 sm:p-4 overflow-y-auto max-h-[70vh] space-y-3">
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
                const showPreviewControls =
                  !isUser && m.id === lastAssistantMsgId && pendingConfirmation !== null;
                const isHighValue = pendingConfirmation?.required_approvals === 2;
                const stepNumber = pendingConfirmation ? pendingConfirmation.approvals + 1 : 1;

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
                      {showPreviewControls && pendingConfirmation && (
                        <div className="mt-3 pt-2.5 border-t border-stone-100 space-y-2">
                          {pendingExpired ? (
                            <p className="text-xs text-amber-700">
                              This preview has expired. Ask Genie for a fresh preview.
                            </p>
                          ) : (
                            <>
                              {isHighValue && (
                                <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                                  Step {stepNumber} of 2: high-value order (above ₹2,000).{' '}
                                  {stepNumber === 1
                                    ? 'First confirmation required.'
                                    : 'Final confirmation required.'}
                                </p>
                              )}
                              <p className="text-xs text-stone-600">
                                Type &ldquo;yes&rdquo;, click Confirm, or say &ldquo;confirm order&rdquo;.
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={busy || actionInFlightRef.current}
                                  onClick={() => handleConfirmationAction('yes')}
                                  className="rounded-lg bg-orange-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
                                >
                                  {isHighValue
                                    ? `Confirm (Step ${stepNumber} of 2)`
                                    : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy || actionInFlightRef.current}
                                  onClick={() => handleConfirmationAction('no')}
                                  className="rounded-lg border border-stone-300 bg-white px-3.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                                >
                                  Cancel
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                      {!isUser && <ToolTrace parts={m.parts} />}
                    </div>
                  </div>
                );
              })
            )}
            {streamError && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs p-2.5">
                {streamError}
              </div>
            )}
            {(historyError || chatErrorText) && (
              <div
                role="alert"
                className="mt-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs p-2.5 flex items-center justify-between gap-2"
              >
                <span>{chatErrorText ?? historyError}</span>
                <button
                  type="button"
                  onClick={handleSafeRetry}
                  className="shrink-0 rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
          <div className="border-t border-stone-200 bg-white p-3 space-y-2">
            {(speech.micError || voiceNotice || lastHeard || speech.listening || speech.transcribing) && (
              <div
                className={`text-xs rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                  speech.micError
                    ? 'bg-red-50 border border-red-200 text-red-700'
                    : voiceNotice
                      ? 'bg-amber-50 border border-amber-200 text-amber-800'
                      : 'bg-orange-50 border border-orange-200 text-orange-800'
                }`}
              >
                <span>
                  {lastHeard && !speech.listening && !speech.transcribing && (
                    <span className="font-medium mr-1.5">
                      I heard: &ldquo;{lastHeard}&rdquo;{speech.micError || voiceNotice ? ' — ' : ''}
                    </span>
                  )}
                  {speech.micError ??
                    voiceNotice ??
                    (speech.transcribing
                      ? 'Transcribing…'
                      : speech.listening
                        ? `Listening… (${speech.recordingSeconds}s / 10s) — click "Stop & send" or pause 2s`
                        : '')}
                </span>
                {(speech.micError || voiceNotice || (lastHeard && !speech.listening && !speech.transcribing)) && (
                  <button
                    type="button"
                    onClick={() => {
                      speech.setMicError(null);
                      setVoiceNotice(null);
                      setLastHeard(null);
                    }}
                    className="shrink-0 text-[11px] font-medium underline"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            )}
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <Composer
                  disabled={busy || speech.transcribing}
                  onSend={(text) => {
                    lastInputWasVoiceRef.current = false;
                    setVoiceNotice(null);
                    clearError();
                    void sendMessage({ text });
                  }}
                />
              </div>
              {speech.speechInputSupported && (
                <>
                  <select
                    aria-label="Voice language"
                    value={speech.lang}
                    disabled={busy || speech.listening || speech.transcribing}
                    onChange={(e) => speech.setLang(e.target.value as 'en-IN' | 'hi-IN')}
                    className="rounded-xl border border-stone-300 bg-white px-2 py-2.5 text-xs text-stone-700 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  >
                    <option value="en-IN">EN-IN</option>
                    <option value="hi-IN">HI-IN</option>
                  </select>
                  <button
                    type="button"
                    aria-label={speech.listening ? 'Stop and send voice message' : 'Start voice input'}
                    disabled={busy || speech.transcribing}
                    onClick={() => {
                      if (speech.listening) {
                        speech.finishAndSend();
                      } else {
                        void speech.startListening();
                      }
                    }}
                    className={`rounded-xl px-3 py-2.5 text-xs font-medium border shrink-0 transition-colors disabled:opacity-50 ${
                      speech.listening
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-50'
                    }`}
                  >
                    {speech.transcribing ? 'Transcribing…' : speech.listening ? 'Stop & send' : 'Mic'}
                  </button>
                </>
              )}
              {speech.speechOutputSupported && (
                <button
                  type="button"
                  aria-label={
                    speech.speaking
                      ? 'Stop speaking'
                      : speech.muted
                        ? 'Unmute spoken replies'
                        : 'Mute spoken replies'
                  }
                  onClick={() => {
                    if (speech.speaking) {
                      speech.stopSpeaking();
                    } else {
                      speech.toggleMute();
                    }
                  }}
                  className="rounded-xl px-3 py-2.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 shrink-0"
                >
                  {speech.speaking ? 'Stop' : speech.muted ? 'Muted' : 'Mute'}
                </button>
              )}
            </div>
          </div>
        </section>

        <div className="hidden lg:block min-w-0">{sidePanelContent}</div>
      </main>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex justify-end" role="dialog" aria-modal="true" aria-label="Cart and Orders">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative z-10 w-full max-w-sm bg-stone-50 h-full shadow-xl flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-stone-200 bg-white">
              <span className="font-semibold text-sm text-stone-900">
                {activeTab === 'cart' ? 'Cart' : 'Orders'}
              </span>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg px-2 py-1 text-sm text-stone-600 hover:bg-stone-100"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">{sidePanelContent}</div>
          </div>
        </div>
      )}
    </div>
  );
}
