import { useState, type FormEvent } from 'react';
import { loginEmail, type UserProfile } from '../api';
import { DemoPresets } from '../components/DemoPresets';

export function Login({
  onAuth,
  onGoSignup,
  initialError,
}: {
  onAuth: (user: UserProfile) => void;
  onGoSignup: () => void;
  initialError?: string | null;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(initialError ?? null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const user = await loginEmail(email, password);
      onAuth(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 space-y-6 shadow-sm">
        <div>
          <h1 className="text-xl font-bold text-stone-900">Twiggy Genie</h1>
          <p className="text-sm text-stone-500 mt-1">Sign in or pick a demo preset to start ordering.</p>
        </div>

        {error && (
          <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2.5 rounded-lg">
            {error}
          </div>
        )}

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Quick Demo Presets
          </div>
          <DemoPresets onSuccess={onAuth} onError={(msg) => setError(msg)} />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 border-t border-stone-200 pt-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Account Login
          </div>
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
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="w-full rounded-lg bg-stone-900 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            Sign in
          </button>
        </form>

        <div className="text-center text-xs text-stone-600 pt-2 border-t border-stone-100">
          New to Twiggy Genie?{' '}
          <button
            type="button"
            onClick={onGoSignup}
            className="text-orange-600 font-medium hover:underline"
          >
            Create an account
          </button>
        </div>
      </div>
    </div>
  );
}
