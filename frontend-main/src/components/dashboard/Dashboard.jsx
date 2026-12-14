import React, { useState, useEffect, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Search, GitBranch, Plus, AlertCircle } from 'lucide-react';
import { API_BASE_URL, authHeaders } from '../../config/api';
import { useAuth } from '../../authContext';
import RepoCard from './RepoCard';
import PageLayout from '../PageLayout';
import { Button, EmptyState, RepoCardSkeleton } from '../ui';
import './dashboard.css';

/* ------------------------------------------------------------------ */
/* Dashboard                                                            */
/* ------------------------------------------------------------------ */

const Dashboard = ({ explore = false }) => {
  const [repositories, setRepositories] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('updated');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const { currentUser: userId } = useAuth();
  const { state } = useLocation();

  useEffect(() => {
    let request;

    const fetchRepositories = async () => {
      if (!userId && !explore) {
        setLoading(false);
        return;
      }
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      try {
        const path = explore ? '/repo/all' : `/repo/user/${userId}?includeShared=true`;
        const response = await fetch(`${API_BASE_URL}${path}`, { headers: authHeaders(), signal });
        const data = await response.json();
        const repos = explore ? data : data.repositories;
        if (!response.ok || !Array.isArray(repos)) {
          throw new Error(data.error || 'Unexpected repository response');
        }
        setRepositories(repos);
        setError('');
      } catch (err) {
        if (err.name === 'AbortError') return;
        setError('Could not load repositories. Please try again.');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    fetchRepositories();
    window.addEventListener('groot:access', fetchRepositories);
    window.addEventListener('focus', fetchRepositories);
    const timer = setInterval(() => {
      if (!document.hidden) fetchRepositories();
    }, 15000);
    return () => {
      request?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', fetchRepositories);
      window.removeEventListener('groot:access', fetchRepositories);
    };
  }, [explore, userId]);

  // Filter + sort
  const searchResults = useMemo(() => {
    let filtered = [...repositories];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter((repo) =>
        repo.name.toLowerCase().includes(q) ||
        (repo.description || '').toLowerCase().includes(q)
      );
    }

    if (sortBy === 'name') {
      filtered.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortBy === 'updated') {
      filtered.sort(
        (a, b) => Math.max(+new Date(b.updatedAt || 0), +new Date(b.latestCommit?.date || 0)) -
          Math.max(+new Date(a.updatedAt || 0), +new Date(a.latestCommit?.date || 0))
      );
    }

    return filtered;
  }, [searchQuery, repositories, sortBy]);

  return (
    <PageLayout>
      {/* Header */}
      <div className="dashboard__header">
        <h1 className="dashboard__title">{explore ? 'Public repositories' : 'Repositories'}</h1>
        {!explore && <Link to="/create">
          <Button variant="primary" size="sm">
            <Plus size={15} aria-hidden="true" />
            New repository
          </Button>
        </Link>}
      </div>

      {!explore && state?.deletedRepository && (
        <p className="dashboard__notice" role="status">
          Deleted {state.deletedRepository}.{state.cleanupIncomplete && ' Some related records still need cleanup.'}
        </p>
      )}

      {/* Toolbar */}
      <div className="dashboard__toolbar">
        <div className="dashboard__search-wrapper">
          <Search
            size={15}
            className="dashboard__search-icon"
            aria-hidden="true"
          />
          <input
            className="dashboard__search"
            type="search"
            placeholder="Find a repository…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search repositories"
          />
        </div>

        <select
          className="dashboard__sort"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          aria-label="Sort repositories"
        >
          <option value="updated">Last updated</option>
          <option value="name">Name</option>
        </select>
      </div>

      {/* Error */}
      {error && !loading && (
        <div className="dashboard__error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          {error}
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="skeleton-list" aria-label="Loading repositories" aria-busy="true">
          {[...Array(4)].map((_, i) => (
            <RepoCardSkeleton key={i} />
          ))}
        </div>
      ) : searchResults.length === 0 ? (
        <EmptyState
          icon={<GitBranch size={48} />}
          title={
            searchQuery
              ? `No results for "${searchQuery}"`
              : 'No repositories yet'
          }
          description={
            searchQuery
              ? 'Try a different search term.'
              : explore ? 'Public repositories will appear here.' : 'Create your first Groot repository to start tracking changes.'
          }
          action={
            !searchQuery && !explore && (
              <Link to="/create">
                <Button variant="primary">
                  <Plus size={15} aria-hidden="true" />
                  Create repository
                </Button>
              </Link>
            )
          }
        />
      ) : (
        <div className="repo-grid">
          {searchResults.map((repo) => (
            <RepoCard key={repo._id} repo={repo} />
          ))}
        </div>
      )}
    </PageLayout>
  );
};

export default Dashboard;
