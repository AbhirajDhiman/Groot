import React, { lazy, Suspense } from 'react';
import { Navigate, useLocation, useRoutes } from 'react-router-dom';
import HomePage from './components/HomePage';
import Dashboard from './components/dashboard/Dashboard';
import CreateRepo from './components/dashboard/CreateRepo';
import RepositoryDetail from './components/dashboard/RepositoryDetail';
import Profile from './components/user/Profile';
import Login from './components/auth/Login';
import Signup from './components/auth/Signup';
import { useAuth } from './authContext';

const CustomerLogosPage = lazy(() => import('./components/CustomerLogosPage'));

export default function ProjectRoutes() {
  const { currentUser, checkingSession, sessionError, retrySession } = useAuth();
  const location = useLocation();
  const signIn = <Navigate to="/auth" state={{ returnTo: location.pathname }} replace />;

  const routes = useRoutes([
    { path: '/', element: currentUser ? <Navigate to="/dashboard" replace /> : <HomePage /> },
    { path: '/dashboard', element: currentUser ? <Dashboard key="mine" /> : signIn },
    { path: '/customer-logos', element: <Suspense fallback={null}><CustomerLogosPage /></Suspense> },
    { path: '/explore', element: <Dashboard key="public" explore /> },
    { path: '/repositories/:id', element: <RepositoryDetail /> },
    { path: '/create', element: currentUser ? <CreateRepo /> : signIn },
    { path: '/profile', element: currentUser ? <Profile /> : signIn },
    { path: '/auth', element: currentUser ? <Navigate to={location.state?.returnTo || '/dashboard'} replace /> : <Login /> },
    { path: '/signup', element: currentUser ? <Navigate to={location.state?.returnTo || '/dashboard'} replace /> : <Signup /> },
    { path: '*', element: <Navigate to="/" replace /> },
  ]);

  if (location.pathname === '/customer-logos') return routes;
  if (checkingSession) return <main className="auth-page"><p role="status">Checking your session…</p></main>;
  if (sessionError && !currentUser) return <main className="auth-page">
    <p role="alert">{sessionError}</p>
    <button type="button" onClick={retrySession}>Retry</button>
  </main>;
  return routes;
}
