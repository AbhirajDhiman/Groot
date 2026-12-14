import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderGit2, GitCommitHorizontal, UsersRound } from 'lucide-react';
import { useAuth } from '../../authContext';
import dotsSource from './source-data.json';
import indiaFlag from './assets/india.svg';
import './style.css';

const features = [
  { text: 'Public and private repositories', Icon: FolderGit2 },
  { text: 'Commit history', Icon: GitCommitHorizontal },
  { text: 'Team collaboration', Icon: UsersRound },
];

const labels = {
  India: 'Private repository',
  Spain: 'Commit history',
  Kenya: 'Contribution activity',
  Brazil: 'Repository files',
  Philippines: 'Collaborator access',
  Canada: 'Shared workspace',
};

const { dots } = dotsSource;
const mobileDots = Object.keys(labels).map((country) => dots.find((dot) => dot.country === country));

function Flag({ dot }) {
  if (dot.country === 'India') return <img className="map-dot_country-flag india" src={indiaFlag} alt="" />;
  return <span className="map-dot_country-flag" aria-hidden="true" dangerouslySetInnerHTML={{ __html: dot.flag }} />;
}

export default function App() {
  const { currentUser } = useAuth();
  const [active, setActive] = useState([]);
  const [mobileIndex, setMobileIndex] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const hero = useRef(null);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event) => setReducedMotion(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) return;
    let last = [];
    let visible = true;
    const selectPulses = () => {
      if (!visible || document.hidden) return;
      const candidates = dots.map((_, index) => index)
        .filter((index) => !last.includes(index) && !dots[index].class.includes('_41'));
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      last = candidates.slice(0, 5);
      setActive(last);
    };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    observer.observe(hero.current);
    selectPulses();
    const pulses = setInterval(selectPulses, 2000);
    const cards = setInterval(() => {
      if (visible && !document.hidden) setMobileIndex((i) => (i + 1) % mobileDots.length);
    }, 1800);
    return () => {
      observer.disconnect();
      clearInterval(pulses);
      clearInterval(cards);
    };
  }, [reducedMotion]);

  const currentCard = mobileDots[mobileIndex];
  const nextCard = mobileDots[(mobileIndex + 1) % mobileDots.length];

  return (
    <main>
      <section ref={hero} className="hero" aria-labelledby="groot-home-title">
        <div className="gradient" aria-hidden="true" />
        <div className="content">
          <h1 id="groot-home-title">Build together from<br className="desktop-break" /> anywhere.</h1>
          <p className="subtitle">Version control for teams that build,<br className="desktop-break" /> review, and ship together.</p>
          <ul className="features">
            {features.map(({ text, Icon }) => <li key={text}><Icon size={22} aria-hidden="true" /> {text}</li>)}
          </ul>
          <div className="actions">
            {currentUser ? (
              <>
                <Link className="primary-action" to="/dashboard">Open dashboard</Link>
                <Link className="secondary-action" to="/explore">Explore repositories</Link>
              </>
            ) : (
              <>
                <Link className="primary-action" to="/signup">Create an account</Link>
                <Link className="secondary-action" to="/auth">Sign in</Link>
              </>
            )}
          </div>
        </div>

        <div className="world-map" aria-hidden="true">
          <div className="map-image" />
          {dots.map((dot, i) => (
            <div key={i} className={`dot ${dot.role ? 'has-label' : ''} ${!reducedMotion && active.includes(i) ? 'active' : ''}`}
              style={{ left: dot.x / 14.4 + '%', top: dot.y / 4.5 + '%', display: dot.class.includes('_41') ? 'none' : undefined }}>
              <span className="pulse" />
              <span className="point" />
              {dot.role && <div className="label">
                <div className="map-dot_label-wrap">
                  <span className="map-dot_country-label"><Flag dot={dot} /><strong>{labels[dot.country]}</strong></span>
                </div>
              </div>}
            </div>
          ))}
        </div>

        <div className="mobile-cards" aria-hidden="true">
          {!reducedMotion && <div className="mobile-card" key={nextCard.country}>
            <Flag dot={nextCard} /><strong>{labels[nextCard.country]}</strong>
          </div>}
          <div className="mobile-card depart" key={currentCard.country + '-active'}>
            <Flag dot={currentCard} /><strong>{labels[currentCard.country]}</strong>
          </div>
        </div>
      </section>
    </main>
  );
}
