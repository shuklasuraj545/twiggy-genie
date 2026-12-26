import { useState, type FormEvent } from 'react';
import { signup, type UserProfile } from '../api';

const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
const DIETS: Array<{ value: UserProfile['diet']; label: string }> = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-veg' },
];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

export function Signup({
  onAuth,
  onGoLogin,
}: {
  onAuth: (user: UserProfile) => void;
  onGoLogin: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [addressLine, setAddressLine] = useState('');
  const [diet, setDiet] = useState<UserProfile['diet']>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState('500');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggleAllergen(a: string) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user = await signup({
        name,
        email,
        password,
        city,
        address_line: addressLine,
        diet,
        allergens,
        budget: Number(budget) || 500,
      });
      onAuth(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign up failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 space-y-4 shadow-sm">
        <div>
          <h1 className="text-xl font-bold text-stone-900">Create account</h1>
          <p className="text-sm text-stone-500 mt-1">
            Set your delivery address, diet, allergies, and default budget.
          </p>
        </div>

        {error && (
          <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2.5 rounded-lg">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full name"
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 8 characters)"
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as UserProfile['diet'])}
              className="rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
            >
              {DIETS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
          <input
            type="text"
            required
            value={addressLine}
            onChange={(e) => setAddressLine(e.target.value)}
            placeholder="Delivery address"
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <div>
            <div className="text-xs font-medium text-stone-600 mb-1.5">Allergens to block</div>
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
              Default budget (₹)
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
            disabled={busy}
            className="w-full rounded-lg bg-orange-600 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {busy ? 'Creating account...' : 'Sign up'}
          </button>
        </form>

        <div className="text-center text-xs text-stone-600 pt-2 border-t border-stone-100">
          Already have an account?{' '}
          <button
            type="button"
            onClick={onGoLogin}
            className="text-orange-600 font-medium hover:underline"
          >
            Sign in
          </button>
        </div>
      </div>
    </div>
  );
}
