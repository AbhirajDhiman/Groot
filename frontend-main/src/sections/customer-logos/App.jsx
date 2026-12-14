import React from 'react';
import logos from './logos.json';

function LogoList({ duplicate = false }) {
  return <ul className="logo-list" aria-hidden={duplicate}>
    {logos.map((logo, index) => <li key={index} className="logo-cell">
      <div className="logo" style={{ width: logo.width, height: logo.height }} dangerouslySetInnerHTML={{ __html: logo.svg }} />
    </li>)}
  </ul>;
}

export default function App() {
  return <main>
    <section className="customer-logos" aria-label="Customers">
      <div className="outer-gutter" />
      <div className="section-content">
        <div className="section-row">
          <p className="section-caption">Powering ideas for the best &amp; brightest</p>
          <div className="logo-window">
            <div className="tracks">
              <div className="hover-offset"><LogoList /></div>
              <div className="hover-offset"><LogoList duplicate /></div>
            </div>
            <div className="edge-fade" aria-hidden="true">
              <div className="blur blur-strong" />
              <div className="blur blur-medium" />
              <div className="blur blur-fine" />
            </div>
          </div>
        </div>
        <i className="corner-marker" aria-hidden="true" />
      </div>
    </section>
  </main>;
}
