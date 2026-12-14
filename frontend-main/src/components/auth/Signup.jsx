import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlertCircle, Check } from 'lucide-react';
import axios from 'axios';
import { useAuth } from '../../authContext';
import { API_BASE_URL } from '../../config/api';
import { Button } from '../ui';
import { Input } from '../ui';
import './auth.css';

const Signup = () => {
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [website, setWebsite] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [availability, setAvailability] = useState(null);
  const handle = username.trim();
  const validHandle = /^[a-z0-9][a-z0-9_-]{2,38}$/i.test(handle);
  const status = availability?.handle === handle ? availability.status : null;

  useEffect(() => {
    if (!validHandle) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { data } = await axios.get(`${API_BASE_URL}/users/username-availability`, {
          params: { username: handle }, signal: controller.signal,
        });
        setAvailability({ handle, status: data.available ? 'available' : 'taken' });
      } catch (err) {
        if (!axios.isCancel(err)) setAvailability({ handle, status: 'unavailable' });
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [handle, validHandle]);
  const { state } = useLocation();
  const { setCurrentUser } = useAuth();

  const handleSignup = async (e) => {
    e.preventDefault();
    setError('');

    if (!validHandle || !email.trim() || password.length < 8 || status === 'taken') {
      setError('Enter an available username, email address, and password of at least 8 characters.');
      return;
    }

    try {
      setLoading(true);
      const res = await axios.post(`${API_BASE_URL}/signup`, {
        email: email,
        password: password,
        username: handle,
        website,
      }, { timeout: 15000 });

      localStorage.setItem('token', res.data.token);
      localStorage.setItem('userId', res.data.userId);

      setCurrentUser(res.data.userId);
      setLoading(false);

    } catch (err) {
      if (err.response?.data?.field === 'username') setAvailability({ handle, status: 'taken' });
      const message =
        err.response?.data?.error || 'Signup failed. Please check your details.';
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
        <h1 className="auth-card__title">Create your account</h1>

        {error && (
          <div className="auth-card__error" role="alert">
            <AlertCircle size={16} className="auth-card__error-icon" aria-hidden="true" />
            {error}
          </div>
        )}

        <form className="auth-card__form" onSubmit={handleSignup} noValidate>
          <Input
            label="Username"
            id="Username"
            name="Username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            maxLength={39}
            hint={status === 'available' ? <span className="auth-handle-available" role="status"><Check size={14} aria-hidden="true" /> Username available</span> :
              status === 'unavailable' ? 'Availability will be checked on signup.' : '3–39 letters, numbers, hyphens, or underscores.'}
            error={status === 'taken' ? 'This username is taken.' : undefined}
            required
            disabled={loading}
            mono
          />

          <Input
            label="Email address"
            id="Email"
            name="Email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            disabled={loading}
          />

          <Input
            label="Password"
            id="Password"
            name="Password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={loading}
          />

          <div className="auth-form-trap" aria-hidden="true">
            <label htmlFor="signup-website">Leave this blank</label>
            <input id="signup-website" name="website" value={website} onChange={(event) => setWebsite(event.target.value)} tabIndex={-1} autoComplete="off" />
          </div>
          <div className="auth-card__submit">
            <Button type="submit" full loading={loading} disabled={loading || status === 'taken'}>
              {loading ? 'Creating account…' : 'Create account'}
            </Button>
          </div>
        </form>
      </div>

      {/* Footer */}
      <div className="auth-footer">
        Already have an account?{' '}
        <Link to="/auth" state={state}>Sign in</Link>
      </div>
    </div>
  );
};

export default Signup;
