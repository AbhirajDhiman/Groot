import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import axios from 'axios';
import { useAuth } from '../../authContext';
import { API_BASE_URL } from '../../config/api';
import { Button } from '../ui';
import { Input } from '../ui';
import './auth.css';

const Login = () => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { state } = useLocation();
  const { setCurrentUser } = useAuth();

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');

    if (!identifier.trim() || !password) {
      setError('Enter your username or email and password.');
      return;
    }

    try {
      setLoading(true);
      const res = await axios.post(`${API_BASE_URL}/login`, {
        [identifier.includes('@') ? 'email' : 'username']: identifier.trim(),
        password: password,
      }, { timeout: 15000 });

      localStorage.setItem('token', res.data.token);
      localStorage.setItem('userId', res.data.userId);

      setCurrentUser(res.data.userId);
      setLoading(false);

    } catch (err) {
      const message =
        err.response?.data?.error || 'Login failed. Please check your credentials.';
      setError(message);
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      {/* Brand */}
      <Link to="/" className="auth-page__brand" aria-label="Groot home">
        <img className="auth-page__brand-icon" src="/groot-mark.svg" alt="" />
        <span className="auth-page__brand-name">groot</span>
      </Link>

      {/* Main card */}
      <div className="auth-card">
        <h1 className="auth-card__title">Sign in to Groot</h1>

        {error && (
          <div className="auth-card__error" role="alert">
            <AlertCircle size={16} className="auth-card__error-icon" aria-hidden="true" />
            {error}
          </div>
        )}

        <form className="auth-card__form" onSubmit={handleLogin} noValidate>
          <Input
            label="Username or email"
            id="login-identifier"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
            disabled={loading}
          />

          <Input
            label="Password"
            id="Password"
            name="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={loading}
          />

          <div className="auth-card__submit">
            <Button type="submit" full loading={loading} disabled={loading}>
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>
          </div>
        </form>
      </div>

      {/* Footer */}
      <div className="auth-footer">
        New to Groot?{' '}
        <Link to="/signup" state={state}>Create an account</Link>
      </div>
    </div>
  );
};

export default Login;
