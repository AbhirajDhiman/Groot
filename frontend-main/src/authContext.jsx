import React, { createContext, useContext, useEffect, useState } from 'react';
import { API_BASE_URL, authHeaders } from './config/api';

const AuthContext = createContext();

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }) {
  const [currentUser, setCurrentUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(() => Boolean(localStorage.getItem('token')));
  const [sessionError, setSessionError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let controller;
    async function verifySession() {
      controller?.abort();
      const token = localStorage.getItem('token');
      if (!token) {
        setCurrentUser(null);
        setCheckingSession(false);
        setSessionError('');
        return;
      }

      controller = new AbortController();
      const { signal } = controller;
      try {
        const response = await fetch(`${API_BASE_URL}/me`, { headers: authHeaders(), signal });
        if (signal.aborted || token !== localStorage.getItem('token')) return;
        if (response.status === 401) {
          localStorage.removeItem('token');
          localStorage.removeItem('userId');
          setCurrentUser(null);
        } else {
          if (!response.ok) throw new Error('Session unavailable');
          const { userId } = await response.json();
          if (signal.aborted || token !== localStorage.getItem('token')) return;
          localStorage.setItem('userId', userId);
          setCurrentUser(userId);
        }
        setSessionError('');
        setCheckingSession(false);
      } catch (err) {
        if (err.name !== 'AbortError' && token === localStorage.getItem('token')) {
          setSessionError('Could not verify your session. Check the connection and try again.');
          setCheckingSession(false);
        }
      }
    }

    verifySession();
    const onStorage = (event) => {
      if (event.key === 'token' || event.key === null) {
        setCurrentUser(null);
        setCheckingSession(Boolean(localStorage.getItem('token')));
        verifySession();
      }
    };
    const checkVisibleSession = () => {
      if (!document.hidden && localStorage.getItem('token')) verifySession();
    };
    const sessionTimer = setInterval(checkVisibleSession, 30000);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', checkVisibleSession);
    document.addEventListener('visibilitychange', checkVisibleSession);
    return () => {
      controller?.abort();
      clearInterval(sessionTimer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', checkVisibleSession);
      document.removeEventListener('visibilitychange', checkVisibleSession);
    };
  }, [attempt]);

  function retrySession() {
    setCheckingSession(true);
    setSessionError('');
    setAttempt((value) => value + 1);
  }

  return (
    <AuthContext.Provider value={{ currentUser, setCurrentUser, checkingSession, sessionError, retrySession }}>
      {children}
    </AuthContext.Provider>
  );
}
