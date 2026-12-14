import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL, authHeaders } from '../../config/api';
import RelativeTime from '../ui/RelativeTime';

export default function RecentProfileCommits() {
  const [commits, setCommits] = useState([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let request;
    async function refresh() {
      request?.abort();
      request = new AbortController();
      try {
        const response = await fetch(`${API_BASE_URL}/me/commits`, { headers: authHeaders(), signal: request.signal });
        if (!response.ok) throw new Error('Could not load commits');
        setCommits(await response.json());
        setError(false);
      } catch (err) {
        if (err.name !== 'AbortError') setError(true);
      }
    }
    const onStorage = (event) => {
      if (event.key === 'groot:lastCommit') refresh();
    };
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      request?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  if (!commits.length && !error) return null;

  return (
    <section aria-label="Recent commits">
      <h2 className="profile-section-title">Recent commits</h2>
      {error && <p role="alert">Could not refresh your recent commits.</p>}
      <ul className="profile-commits">
        {commits.map((commit) => <li key={commit._id}>
          <Link to={`/repositories/${commit.repository}`}>{commit.message}</Link>
          <small>{commit.repositoryName}{commit.sample && ' · Sample'} · <RelativeTime date={commit.date} /></small>
        </li>)}
      </ul>
    </section>
  );
}
