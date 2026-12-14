import React from 'react';
import { Link } from 'react-router-dom';
import GlobalEmploymentHero from '../sections/global-employment-hero/App.jsx';
import './HomePage.css';

export default function HomePage() {
  return (
    <div className="groot-home">
      <header className="groot-home__header">
        <nav className="groot-home__nav" aria-label="Primary navigation">
          <Link to="/" className="groot-home__brand" aria-label="Groot home">
            <img src="/groot-mark.svg" alt="" width="36" height="36" />
            <span>groot</span>
          </Link>
          <Link to="/explore">Explore repositories</Link>
        </nav>
      </header>
      <div className="global-employment-hero-root"><GlobalEmploymentHero /></div>
    </div>
  );
}
