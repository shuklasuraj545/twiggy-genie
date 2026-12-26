import { useState, type FormEvent } from 'react';
import { createMcpToken, logout, updateProfile, type UserProfile } from '../api';

const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
const DIETS: Array<{ value: UserProfile['diet']; label: string }> = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-veg' },
];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

export function Profile({
  user,
  onUpdated,
  onBack,
  onLogout,
}: {
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
  onBack: () => void;
  onLogout: () => void;
}) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [addressLine, setAddressLine] = useState(user.address_line);
  const [diet, setDiet] = useState<UserProfile['diet']>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(String(user.budget));
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [mcpToken, setMcpToken] = useState<{ token: string; expires_at: string } | null>(null);
  const [minting, setMinting] = useState(false);
  const [copied, setCopied] = useState(false);

  function toggleAllergen(a: string) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await updateProfile({
        name,
        city,
        address_line: addressLine,
        diet,
        allergens,
        budget: Number(budget) || 500,
      });
      onUpdated(updated);
      setStatus('Profile saved. Any pending order confirmation has been voided.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateToken() {
    setMinting(true);
    setError(null);
    setCopied(false);
    try {
      const created = await createMcpToken();
      setMcpToken(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create MCP token');
    } finally {
      setMinting(false);
    }
  }

  async function handleCopy() {
    if (!mcpToken) return;
    await navigator.clipboard.writeText(mcpToken.token);
    setCopied(true);
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-stone-200 bg-white px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-stone-600 hover:text-stone-900 font-medium"
          >
            ← Back to Chat
          </button>
          <span className="font-bold text-stone-900">Profile &amp; MCP Token</span>
        </div>
        <button
          type="button"
          onClick={() => void logout().then(onLogout)}
          className="text-xs text-stone-600 hover:text-stone-900"
        >
          Sign out
        </button>
      </header>

      <main className="max-w-2xl w-full mx-auto p-4 space-y-6">
        <section className="rounded-2xl border border-stone-200 bg-white p-6 space-y-4">
          <h2 className="font-semibold text-stone-900">Account Profile</h2>
          {user.email && <p className="text-xs text-stone-500">Email: {user.email}</p>}

          {error && (
            <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2.5 rounded-lg">
              {error}
            </div>
          )}
          {status && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-2.5 rounded-lg">
              {status}
            </div>
          )}

          <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">Diet</label>
                <select
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as UserProfile['diet'])}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
                >
                  {DIETS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                Delivery Address
              </label>
              <input
                type="text"
                required
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <div className="text-xs font-medium text-stone-600 mb-1.5">Allergens</div>
              <div className="flex flex-wrap gap-2">
                {ALLERGENS.map((a) => (
                  <label
                    key={a}
                    className="inline-flex items-center gap-1.5 text-xs rounded-full border border-stone-200 px-2.5 py-1 cursor-pointer hover:bg-stone-50"
                  >
                    <input
                      type="checkbox"
                      checked={allergens.includes(a)}
                      onChange={() => toggleAllergen(a)}
                    />
                    {a.replace('_', ' ')}
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                Default Budget (₹)
              </label>
              <input
                type="number"
                required
                min={1}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save profile'}
            </button>
          </form>
        </section>

        <section className="rounded-2xl border border-stone-200 bg-white p-6 space-y-3">
          <h2 className="font-semibold text-stone-900">MCP Bearer Token</h2>
          <p className="text-xs text-stone-600">
            Generate a 30-day token to connect Claude Desktop, Cursor, or MCP Inspector to{' '}
            <code className="bg-stone-100 px-1 py-0.5 rounded">/mcp</code>. The token is shown only
            once.
          </p>
          <button
            type="button"
            disabled={minting}
            onClick={() => void handleCreateToken()}
            className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-800 disabled:opacity-50"
          >
            {minting ? 'Generating...' : 'Generate MCP Token'}
          </button>

          {mcpToken && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
              <div className="text-xs font-medium text-amber-900">
                Copy this token now — it will not be shown again.
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded bg-white px-2 py-1.5 text-xs border border-amber-200">
                  {mcpToken.token}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="shrink-0 rounded border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-amber-100"
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="text-[11px] text-amber-800">
                Expires: {new Date(mcpToken.expires_at).toLocaleString()}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
