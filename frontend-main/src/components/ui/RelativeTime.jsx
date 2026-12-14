import React, { useEffect, useState } from 'react';

const formatter = new Intl.RelativeTimeFormat(undefined, { style: 'short' });

function label(isoDate, now) {
  const minutes = Math.max(0, Math.floor((now - new Date(isoDate).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return formatter.format(-minutes, 'minute');
  if (minutes < 1440) return formatter.format(-Math.floor(minutes / 60), 'hour');
  return formatter.format(-Math.floor(minutes / 1440), 'day');
}

export default function RelativeTime({ date }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);
  return <time dateTime={date} title={new Date(date).toLocaleString()}>{label(date, now)}</time>;
}
