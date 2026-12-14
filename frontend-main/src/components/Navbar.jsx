import React, { useState, useEffect, useRef } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Plus, User, LogOut, ChevronDown, LayoutDashboard } from 'lucide-react';
import { API_BASE_URL, authHeaders, avatarUrl } from '../config/api';
import { useAuth } from '../authContext';
import { Avatar } from './ui';
import Notifications from './Notifications';
import './Navbar.css';

const Navbar = () => {
  const { currentUser, setCurrentUser } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [account, setAccount] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const triggerRef = useRef(null);

  const displayName = account?.id === currentUser ? account.username : '';
  useEffect(() => {
    if (!currentUser) return;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/userProfile/${currentUser}`, {
      headers: authHeaders(),
      signal: controller.signal,
    }).then((response) => {
      if (response.ok) return response.json();
    }).then((user) => {
      if (user?.username) setAccount({ id: currentUser, username: user.username, avatarVersion: user.avatarVersion });
    }).catch((error) => {
      if (error.name !== 'AbortError') console.error('Could not load account name', error);
    });
    return () => controller.abort();
  }, [currentUser]);

  useEffect(() => {
    const updateAvatar = (event) => setAccount((user) => user && { ...user, avatarVersion: event.detail });
    window.addEventListener('groot:avatar', updateAvatar);
    return () => window.removeEventListener('groot:avatar', updateAvatar);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      const target = e.target;
      const triggerEl = triggerRef.current;
      const menuEl = menuRef.current;

      if (
        menuEl &&
        !menuEl.contains(target) &&
        (!triggerEl || !triggerEl.contains(target))
      ) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpen]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('userId');
    setCurrentUser(null);
    setMenuOpen(false);
    navigate('/', { replace: true });
  };

  return (
    <header className="navbar" role="banner">
      <div className="navbar__inner">
        {/* Brand */}
        <Link
          to={currentUser ? '/dashboard' : '/'}
          reloadDocument={Boolean(currentUser && /^\/dashboard\/?$/i.test(location.pathname))}
          className="navbar__brand"
          aria-label={currentUser ? 'Groot dashboard' : 'Groot home'}
        >
          <img className="navbar__logo-icon" src="/groot-mark.svg" alt="" />
          <span className="navbar__wordmark">groot</span>
        </Link>

        {/* Right-side actions */}
        <nav className="navbar__actions" aria-label="Primary navigation">
          <NavLink to="/explore" className="navbar__nav-link navbar__explore">Explore</NavLink>
          {currentUser ? <>
            <NavLink to="/dashboard" className="navbar__nav-link" aria-label="Dashboard">
              <LayoutDashboard size={16} aria-hidden="true" />
              <span className="navbar__nav-link-label">Dashboard</span>
            </NavLink>

            {location.pathname !== '/dashboard' && <Link to="/create" className="navbar__nav-link" aria-label="New repository">
              <Plus size={16} aria-hidden="true" />
              <span className="navbar__nav-link-label">New</span>
            </Link>}

            <Notifications key={currentUser} />

            {/* User dropdown */}
            <div className="navbar__dropdown-wrapper">
              <button
                ref={triggerRef}
                className="navbar__user-btn"
                onClick={() => setMenuOpen((o) => !o)}
                aria-haspopup="true"
                aria-expanded={menuOpen}
                aria-label="User menu"
              >
                {displayName ? <Avatar name={displayName} src={avatarUrl(currentUser, account?.avatarVersion)} size="sm" /> : <User size={18} aria-hidden="true" />}
                <ChevronDown size={14} aria-hidden="true" />
              </button>

              {menuOpen && (
                <div
                  ref={menuRef}
                  className="navbar__dropdown"
                  role="menu"
                  aria-label="User options"
                >
                  <div className="navbar__dropdown-header">
                    <span className="navbar__dropdown-username">{displayName || 'Your account'}</span>
                  </div>

                  <Link
                    to="/profile"
                    className="navbar__dropdown-item"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                  >
                    <User size={14} aria-hidden="true" />
                    Profile
                  </Link>

                  <div className="navbar__dropdown-divider" role="separator" />

                  <button
                    className="navbar__dropdown-item navbar__dropdown-item--danger"
                    role="menuitem"
                    onClick={handleLogout}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </> : (
            <Link to="/auth" state={{ returnTo: location.pathname }} className="navbar__nav-link">Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  );
};

export default Navbar;
