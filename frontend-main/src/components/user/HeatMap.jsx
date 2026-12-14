import React, { useEffect, useState } from 'react';
import { API_BASE_URL, authHeaders } from '../../config/api';

function dayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export default function HeatMapProfile() {
  const [counts, setCounts] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    let controller;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      try {
        const response = await fetch(`${API_BASE_URL}/me/activity?timezone=${encodeURIComponent(timezone)}`, {
          headers: authHeaders(), signal: controller.signal,
        });
        if (!response.ok) throw new Error('Activity request failed');
        const days = await response.json();
        setCounts(new Map(days.map(({ date, count }) => [date, count])));
        setError(false);
      } catch (err) {
        if (err.name !== 'AbortError') setError(true);
      }
    }

    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    const onStorage = (event) => {
      if (event.key === 'groot:lastCommit') refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      controller?.abort();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  if (error && !counts) return <p role="alert">Could not load contribution activity.</p>;
  if (!counts) return <p role="status">Loading activity…</p>;

  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const first = new Date(today);
  first.setDate(first.getDate() - (51 * 7 + today.getDay()));
  const days = [];
  const labels = [];
  let total = 0;

  for (const day = new Date(first); day <= today; day.setDate(day.getDate() + 1)) {
    const key = dayKey(day);
    const count = counts.get(key) || 0;
    total += count;
    if (day.getDay() === 0 && (days.length === 0 || day.getDate() <= 7)) {
      labels.push({ name: day.toLocaleDateString(undefined, { month: 'short' }), column: days.length / 7 + 1 });
    }
    const title = `${key} · ${count} ${count === 1 ? 'commit' : 'commits'}`;
    days.push(<div key={key} role="img" aria-label={title} title={title} className="profile-heatmap__day" data-level={Math.min(count, 4)} />);
  }

  return (
    <>
      <p className="profile-heatmap__summary">{total} {total === 1 ? 'commit' : 'commits'} in the last 52 weeks</p>
      <div className="profile-heatmap__scroll">
        <div className="profile-heatmap__months" aria-hidden="true">
          {labels.map(({ name, column }) => <span key={column} style={{ gridColumn: column }}>{name}</span>)}
        </div>
        <div className="profile-heatmap__grid" aria-label="Daily commit activity">{days}</div>
      </div>
      {error && <p role="alert">Could not refresh activity. Showing the last loaded counts.</p>}
    </>
  );
}
