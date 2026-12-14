import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell } from 'lucide-react';
import axios from 'axios';
import { API_BASE_URL, authHeaders, avatarUrl } from '../config/api';
import { Avatar, Button } from './ui';
import RelativeTime from './ui/RelativeTime';
import './Notifications.css';

export default function Notifications() {
  const [items, setItems] = useState([]);
  const [accepted, setAccepted] = useState(null);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const container = useRef(null);
  const trigger = useRef(null);
  const request = useRef(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    request.current = new AbortController();
    try {
      const { data } = await axios.get(`${API_BASE_URL}/me/invitations`, {
        headers: authHeaders(), signal: request.current.signal,
      });
      setItems(data);
    } catch (err) {
      if (!axios.isCancel(err)) setError('Could not refresh invitations.');
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 10000);
    window.addEventListener('focus', refresh);
    return () => {
      request.current?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    function outside(event) {
      if (!container.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  async function respond(invite, decision) {
    setWorking(true);
    setError('');
    try {
      const path = `/repo/${invite.repository._id}/invitations/${invite._id}`;
      await axios.patch(`${API_BASE_URL}${path}`, { decision }, { headers: authHeaders() });
      request.current?.abort();
      setItems((previous) => previous.filter(({ _id }) => _id !== invite._id));
      if (decision === 'accept') {
        setAccepted(invite.repository);
        window.dispatchEvent(new Event('groot:access'));
      }
      refresh();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not respond to this invitation.');
      refresh();
    } finally {
      setWorking(false);
    }
  }

  return (
    <div ref={container} className="notifications">
      <button ref={trigger} type="button" className="navbar__user-btn notifications__button"
        aria-expanded={open} aria-controls="notification-panel"
        aria-label={items.length ? `Notifications, ${items.length} pending invitations` : 'Notifications'}
        onClick={() => {
          if (!open) {
            setError('');
            refresh();
          }
          setOpen(!open);
        }}>
        <Bell size={18} aria-hidden="true" />
        {items.length > 0 && <span className="notifications__count" aria-hidden="true">{items.length}</span>}
      </button>
      {open && <section className="notifications__panel" id="notification-panel" aria-label="Notifications">
        <h2>Notifications</h2>
        {error && <p role="alert">{error}</p>}
        {accepted && <p role="status">Invitation accepted. <Link to={`/repositories/${accepted._id}`} onClick={() => setOpen(false)}>Open {accepted.name}</Link></p>}
        {!items.length && !error && <p>No pending invitations.</p>}
        <ul>
          {items.map((invite) => (
            <li key={invite._id}>
              <div className="notifications__inviter">
                <Avatar name={invite.inviter?.username || ''} src={avatarUrl(invite.inviter?._id, invite.inviter?.avatarVersion)} size="md" />
                <div>
                  <strong>{invite.inviter?.username || 'A Groot user'}</strong> invited you to <strong>{invite.repository.name}</strong>.
                  <small><RelativeTime date={invite.createdAt} /></small>
                </div>
              </div>
              <div className="notifications__actions">
                <Button size="sm" disabled={working} onClick={() => respond(invite, 'accept')}>Accept</Button>
                <Button size="sm" variant="secondary" disabled={working} onClick={() => respond(invite, 'decline')}>Decline</Button>
              </div>
            </li>
          ))}
        </ul>
      </section>}
    </div>
  );
}
