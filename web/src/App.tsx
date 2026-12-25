import { useEffect, useState } from 'react';
import { fetchMe, type UserProfile } from './api';
import { Chat } from './pages/Chat';
import { Login } from './pages/Login';

export function App() {
  const [user, setUser] = useState<UserProfile | null | undefined>(undefined);

  useEffect(() => {
    void fetchMe()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) {
    return <div className="p-8 text-center text-sm text-stone-500">Loading...</div>;
  }

  if (!user) {
    return <Login onAuth={setUser} />;
  }

  return <Chat user={user} onLogout={() => setUser(null)} />;
}
