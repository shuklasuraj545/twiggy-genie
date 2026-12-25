import { useEffect, useState } from 'react';
import { fetchMe, type UserProfile } from './api';
import { Chat } from './pages/Chat';
import { Login } from './pages/Login';

export function App() {
  const [user, setUser] = useState<UserProfile | null | undefined>(undefined);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    void fetchMe()
      .then((u) => {
        setServerError(null);
        setUser(u);
      })
      .catch((err) => {
        setServerError(err instanceof Error ? err.message : 'API server is unreachable.');
        setUser(null);
      });
  }, []);

  if (user === undefined) {
    return <div className="p-8 text-center text-sm text-stone-500">Loading...</div>;
  }

  if (!user) {
    return <Login onAuth={setUser} initialError={serverError} />;
  }

  return <Chat user={user} onLogout={() => setUser(null)} />;
}
