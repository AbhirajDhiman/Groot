import React, { useState } from 'react';
import axios from 'axios';
import { API_BASE_URL, authHeaders } from '../../config/api';
import { Button, Input } from '../ui';

export default function ChangePassword({ userId }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState(false);

  async function change(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setUpdated(false);
    try {
      const { data } = await axios.put(`${API_BASE_URL}/updateProfile/${userId}`, { currentPassword, password }, {
        headers: authHeaders(), timeout: 15000,
      });
      localStorage.setItem('token', data.token);
      setCurrentPassword('');
      setPassword('');
      setUpdated(true);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not update your password. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="profile-security">
      <summary>Change password</summary>
      <form onSubmit={change}>
        <Input id="profile-current-password" label="Current password" type="password" autoComplete="current-password"
          required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={saving} />
        <Input id="profile-new-password" label="New password" type="password" autoComplete="new-password"
          required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} disabled={saving}
          hint="Use at least 8 characters." />
        <Button type="submit" size="sm" disabled={saving || !currentPassword || password.length < 8}>
          {saving ? 'Saving…' : 'Save password'}
        </Button>
        {updated && <small role="status">Password changed. Other sessions were signed out.</small>}
        {error && <small role="alert">{error}</small>}
      </form>
    </details>
  );
}
