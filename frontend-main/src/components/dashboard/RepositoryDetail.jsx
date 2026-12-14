import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, Globe, Link2, Lock, Users } from 'lucide-react';
import axios from 'axios';
import { API_BASE_URL, authHeaders, avatarUrl } from '../../config/api';
import { useAuth } from '../../authContext';
import PageLayout from '../PageLayout';
import { Avatar, Badge, Button, Input } from '../ui';
import DeleteRepository from './DeleteRepository';
import RepositoryActivity from './RepositoryActivity';
import './RepositoryDetail.css';

function RepositoryView({ id }) {
  const location = useLocation();
  const { currentUser } = useAuth();
  const [repo, setRepo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [username, setUsername] = useState('');
  const [linkStatus, setLinkStatus] = useState('');
  const endpoint = `${API_BASE_URL}/repo/${id}`;
  const shareUrl = new URL(location.pathname, window.location.origin).href;

  const request = useRef(null);
  const refresh = useCallback(async () => {
    request.current?.abort();
    request.current = new AbortController();
    try {
      const { data } = await axios.get(endpoint, { headers: authHeaders(), signal: request.current.signal });
      setRepo(data);
      setLoadError('');
    } catch (error) {
      if (axios.isCancel(error)) return;
      if (error.response?.status === 404) {
        setRepo(null);
        setLoadError('This repository is unavailable. If it’s private, sign in with an account that has access.');
      } else {
        setLoadError('Could not load this repository. Please try again.');
      }
    }
  }, [endpoint]);

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setLinkStatus('Link copied.');
    } catch {
      setLinkStatus('Select and copy the link below.');
    }
  }

  async function updateAccess(action) {
    setWorking(true);
    setActionError('');
    setActionNotice('');
    try {
      await action({ headers: authHeaders() });
      await refresh();
    } catch (error) {
      const message = error.response?.data?.error;
      setActionError(typeof message === 'string' ? message : 'Could not update repository access.');
    } finally {
      setWorking(false);
    }
  }

  function inviteCollaborator(event) {
    event.preventDefault();
    updateAccess(async (config) => {
      await axios.post(`${endpoint}/collaborators`, { username: username.trim() }, config);
      setActionNotice(`Invitation sent to ${username.trim()}.`);
      setUsername('');
    });
  }

  function cancelInvitation(invitationId) {
    updateAccess((config) => axios.delete(`${endpoint}/invitations/${invitationId}`, config));
  }

  function removeCollaborator(userId) {
    updateAccess((config) => axios.delete(`${endpoint}/collaborators/${userId}`, config));
  }

  function toggleVisibility() {
    updateAccess((config) => axios.patch(`${API_BASE_URL}/repo/toggle/${id}`, {}, config));
  }

  return (
    <PageLayout>
      <Link className="repository-detail__back" to={currentUser ? '/dashboard' : '/explore'}>
        <ArrowLeft size={16} aria-hidden="true" /> {currentUser ? 'Repositories' : 'Public repositories'}
      </Link>
      {loadError && <div className="repository-detail__panel">
        <p role="alert">{loadError}</p>
        {!currentUser && <Link to="/auth" state={{ returnTo: location.pathname }}>Sign in</Link>}
      </div>}
      {!repo && !loadError && <p role="status">Loading repository…</p>}
      {repo && <>
        <header className="repository-detail__header">
          <div>
            {repo.owner?.username && <div className="repository-detail__owner">
              <Avatar name={repo.owner.username} src={avatarUrl(repo.owner._id, repo.owner.avatarVersion)} size="sm" /> {repo.owner.username}
            </div>}
            <h1>{repo.name}</h1>
            {repo.description && <p>{repo.description}</p>}
          </div>
          <div className="repository-detail__actions">
            <Badge variant={repo.visibility ? 'public' : 'private'}>
              {repo.visibility ? <Globe size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
              {repo.visibility ? 'Public' : 'Private'}
            </Badge>
            <Button size="sm" variant="secondary" onClick={copyLink}><Link2 size={15} aria-hidden="true" /> Copy link</Button>
            {Array.isArray(repo.collaborators) && <DeleteRepository repository={repo} disabled={working} />}
          </div>
        </header>
        {linkStatus && <p role="status">{linkStatus}</p>}
        {linkStatus.startsWith('Select') && <Input label="Repository link" id="repository-link" value={shareUrl} readOnly onFocus={(event) => event.target.select()} />}
        <div className="repository-detail__grid">
          <RepositoryActivity endpoint={endpoint} canCommit={repo.canCommit} legacyFiles={repo.content} issues={repo.issues || []} />
          <details className="repository-detail__panel">
            <summary><Users size={17} aria-hidden="true" /> Sharing and access</summary>
            <p>{repo.visibility ? 'Anyone with the link can view.' : 'Only the owner and accepted collaborators can view.'}</p>
            {Array.isArray(repo.collaborators) && <>
              <div className="repository-detail__access">
                <Button variant="secondary" disabled={working} onClick={toggleVisibility}>
                  {repo.visibility ? 'Make private' : 'Make public'}
                </Button>
              </div>
              <h2>Collaborators</h2>
              <p>Invite a Groot user by username. They can view and commit after accepting.</p>
              <form onSubmit={inviteCollaborator} className="repository-detail__access">
                <Input label="Username" id="collaborator-username" value={username} onChange={(event) => setUsername(event.target.value)} required />
                <Button type="submit" disabled={working || !username.trim()}>Send invitation</Button>
              </form>
              {repo.collaborators.length > 0 && <ul className="repository-detail__entries">
                {repo.collaborators.map((user) => (
                  <li key={user._id} className="repository-detail__collaborator">
                    <Avatar name={user.username} src={avatarUrl(user._id, user.avatarVersion)} size="sm" /> <span>{user.username} <small>· {user.canCommit ? 'Can commit' : 'Can view'}</small></span>
                    <Button size="sm" variant="secondary" disabled={working} onClick={() => removeCollaborator(user._id)} aria-label={`Remove ${user.username}`}>Remove</Button>
                  </li>
                ))}
              </ul>}
              {repo.invitations.length > 0 && <>
                <h2>Pending invitations</h2>
                <ul className="repository-detail__entries">
                  {repo.invitations.map((invitation) => (
                    <li key={invitation._id} className="repository-detail__collaborator">
                      <span>{invitation.recipient.username}</span>
                      <Button size="sm" variant="secondary" disabled={working} onClick={() => cancelInvitation(invitation._id)}>Cancel</Button>
                    </li>
                  ))}
                </ul>
              </>}
            </>}
            {actionNotice && <p role="status">{actionNotice}</p>}
            {actionError && <p role="alert">{actionError}</p>}
          </details>
        </div>
      </>}
    </PageLayout>
  );
}

export default function RepositoryDetail() {
  const { id } = useParams();
  const { currentUser } = useAuth();
  return <RepositoryView key={`${id}:${currentUser}`} id={id} />;
}
