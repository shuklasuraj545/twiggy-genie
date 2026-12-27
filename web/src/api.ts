export interface UserProfile {
  id: string;
  email?: string | null;
  name: string;
  city: string;
  address_line: string;
  lat: number;
  lng: number;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  budget: number;
}

export interface CartItem {
  cart_item_id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  spice_level: number;
  allergens: string[];
}

export interface Cart {
  restaurant: { id: string; name: string } | null;
  items: CartItem[];
  total: number;
  eta_minutes: number | null;
  warnings: string[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      ...init,
    });
  } catch {
    throw new Error('Cannot reach the API server. Please make sure the backend is running.');
  }

  const text = await res.text();
  let data: (T & { error?: { code: string; message: string } }) | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as T & { error?: { code: string; message: string } };
    } catch {
      // Non-JSON response (for example, Vite proxy error when backend is down)
    }
  }

  if (!res.ok) {
    if (data?.error?.message) {
      throw new Error(data.error.message);
    }
    if (res.status >= 500) {
      throw new Error('API server is down or unreachable (port 3000). Start it with npm run dev.');
    }
    throw new Error(`Request failed (${res.status})`);
  }

  if (!data) {
    throw new Error('API server returned an empty response.');
  }
  return data;
}

export async function fetchMe(): Promise<UserProfile | null> {
  let res: Response;
  try {
    res = await fetch('/api/me', { credentials: 'include' });
  } catch {
    throw new Error('API server is down or unreachable (port 3000). Start it with npm run dev.');
  }
  if (res.status === 401) return null;
  if (res.status >= 500) {
    throw new Error('API server is down or unreachable (port 3000). Start it with npm run dev.');
  }
  if (!res.ok) throw new Error('Failed to load profile');
  const data = (await res.json()) as { user: UserProfile };
  return data.user;
}

export async function loginDemo(
  preset: 'veg_peanut' | 'jain_gluten' | 'nonveg_egg' | 'nonveg',
): Promise<UserProfile> {
  const data = await requestJson<{ user: UserProfile }>('/api/auth/demo', {
    method: 'POST',
    body: JSON.stringify({ preset }),
  });
  return data.user;
}

export async function loginEmail(email: string, password: string): Promise<UserProfile> {
  const data = await requestJson<{ user: UserProfile }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return data.user;
}

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  city: string;
  address_line: string;
  diet: UserProfile['diet'];
  allergens: string[];
  budget: number;
}

export async function signup(input: SignupInput): Promise<UserProfile> {
  const data = await requestJson<{ user: UserProfile }>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.user;
}

export interface UpdateProfileInput {
  name?: string;
  city?: string;
  address_line?: string;
  diet?: UserProfile['diet'];
  allergens?: string[];
  budget?: number;
}

export async function updateProfile(input: UpdateProfileInput): Promise<UserProfile> {
  const data = await requestJson<{ user: UserProfile }>('/api/me', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  return data.user;
}

export interface OrderItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface Order {
  order_id: string;
  status: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  eta_minutes: number;
  placed_at: string;
  history: Array<{ status: string; at: string }>;
}

export async function fetchOrders(): Promise<Order[]> {
  const data = await requestJson<{ orders: Order[] }>('/api/orders');
  return data.orders;
}

export async function cancelOrderApi(orderId: string): Promise<Order> {
  const data = await requestJson<{ order: Order }>(`/api/orders/${orderId}/cancel`, {
    method: 'POST',
  });
  return data.order;
}

export interface SavedMessage {
  id: string;
  role: string;
  parts: unknown;
  createdAt: string;
}

export interface PendingConfirmationInfo {
  id: string;
  total: number;
  expires_at: string;
  approvals: number;
  required_approvals: number;
  requires_high_value_confirmation: boolean;
}

export interface SavedConversationResponse {
  conversation: { id: string; userId: string; constraints: Record<string, unknown> };
  messages: SavedMessage[];
  pendingConfirmation?: PendingConfirmationInfo | null;
}

export async function fetchConversation(
  conversationId: string,
): Promise<SavedConversationResponse | null> {
  const res = await fetch(`/api/conversations/${conversationId}`, {
    credentials: 'include',
  });
  if (res.status === 404 || res.status === 401) return null;
  if (!res.ok) throw new Error('Failed to load conversation history');
  return (await res.json()) as SavedConversationResponse;
}

export async function createMcpToken(): Promise<{ token: string; expires_at: string }> {
  return requestJson<{ token: string; expires_at: string }>('/api/me/token', {
    method: 'POST',
  });
}

export async function transcribeAudioApi(
  blob: Blob,
  options: { durationSeconds: number; hadSpeech: boolean; lang: 'en-IN' | 'hi-IN' },
): Promise<string> {
  let res: Response;
  try {
    res = await fetch('/api/voice/transcribe', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': blob.type || 'audio/webm',
        'x-audio-duration': String(Math.round(options.durationSeconds * 10) / 10),
        'x-had-speech': options.hadSpeech ? 'true' : 'false',
        'x-audio-lang': options.lang,
      },
      body: blob,
    });
  } catch {
    throw new Error('Cannot reach the server to transcribe audio. Please type your message.');
  }

  const text = await res.text();
  let data: { transcript?: string; error?: { code?: string; message?: string } } | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as {
        transcript?: string;
        error?: { code?: string; message?: string };
      };
    } catch {
      // ignore non-JSON body
    }
  }

  if (res.status === 429) {
    throw new Error(
      data?.error?.message ??
        'Voice transcription is busy right now. Please try again in a minute or type your message.',
    );
  }
  if (!res.ok) {
    throw new Error(
      data?.error?.message ?? 'Could not transcribe audio. Please try again or type your message.',
    );
  }

  return (data?.transcript ?? '').trim();
}

export async function logout(): Promise<void> {
  await requestJson('/api/auth/logout', { method: 'POST' });
}

export async function fetchCart(): Promise<Cart> {
  const data = await requestJson<{ cart: Cart }>('/api/cart');
  return data.cart;
}

export async function updateCartItemApi(
  cartItemId: string,
  body: { action: 'set_quantity' | 'remove'; quantity?: number },
): Promise<Cart> {
  const data = await requestJson<{ cart: Cart }>(`/api/cart/items/${cartItemId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return data.cart;
}
