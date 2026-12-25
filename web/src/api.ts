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
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json()) as T & { error?: { code: string; message: string } };
  if (!res.ok) {
    throw new Error(data.error?.message ?? `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchMe(): Promise<UserProfile | null> {
  const res = await fetch('/api/me', { credentials: 'include' });
  if (res.status === 401) return null;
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
