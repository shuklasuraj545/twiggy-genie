import { useEffect, useState } from 'react';
import { fetchMe, type UserProfile } from './api';
import { Chat } from './pages/Chat';
import { Login } from './pages/Login';
import { Profile } from './pages/Profile';
import { Signup } from './pages/Signup';

type RoutePath = '/' | '/login' | '/signup' | '/profile';

function readRoute(): RoutePath {
  const p = window.location.pathname;
  if (p === '/login' || p === '/signup' || p === '/profile') return p;
  return '/';
}

export function App() {
  const [user, setUser] = useState<UserProfile | null | undefined>(undefined);
  const [route, setRoute] = useState<RoutePath>(readRoute);
  const [serverError, setServerError] = useState<string | null>(null);

  function navigate(next: RoutePath) {
    if (window.location.pathname !== next) {
      window.history.pushState({}, '', next);
    }
    setRoute(next);
  }

  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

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
    if (route === '/signup') {
      return (
        <Signup
          onAuth={(u) => {
            setUser(u);
            navigate('/');
          }}
          onGoLogin={() => navigate('/login')}
        />
      );
    }
    return (
      <Login
        onAuth={(u) => {
          setUser(u);
          navigate('/');
        }}
        onGoSignup={() => navigate('/signup')}
        initialError={serverError}
      />
    );
  }

  if (route === '/profile') {
    return (
      <Profile
        user={user}
        onUpdated={setUser}
        onBack={() => navigate('/')}
        onLogout={() => {
          setUser(null);
          navigate('/login');
        }}
      />
    );
  }

  return (
    <Chat
      user={user}
      onOpenProfile={() => navigate('/profile')}
      onLogout={() => {
        setUser(null);
        navigate('/login');
      }}
    />
  );
}
