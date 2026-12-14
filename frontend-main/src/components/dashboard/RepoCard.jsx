import React from 'react';
import { Link } from 'react-router-dom';
import { Clock, GitCommitHorizontal, Globe, Lock } from 'lucide-react';
import { Badge } from '../ui';
import RelativeTime from '../ui/RelativeTime';

const RepoCard = ({ repo }) => {
  const isPublic = repo.visibility === true || repo.visibility === 'public';

  return (
    <article className="repo-card">
      <div className="repo-card__header">
        <Link className="repo-card__name" to={`/repositories/${repo._id}`}>{repo.name}</Link>
        <Badge variant={isPublic ? 'public' : 'private'}>
          {isPublic ? (
            <>
              <Globe size={10} aria-hidden="true" />
              Public
            </>
          ) : (
            <>
              <Lock size={10} aria-hidden="true" />
              Private
            </>
          )}
        </Badge>
      </div>

      {repo.description && (
        <p className="repo-card__description">{repo.description}</p>
      )}

      {(repo.owner?.username || (!repo.latestCommit && repo.updatedAt)) && (
        <div className="repo-card__meta">
          {repo.owner?.username && <span className="repo-card__meta-item">{repo.owner.username}</span>}
          {!repo.latestCommit && repo.updatedAt && (
            <span className="repo-card__meta-item">
              <Clock size={12} aria-hidden="true" />
              <RelativeTime date={repo.updatedAt} />
            </span>
          )}
        </div>
      )}
      {repo.latestCommit && <div className="repo-card__commit">
        <div><GitCommitHorizontal size={15} aria-hidden="true" /> <span>{repo.latestCommit.message}</span></div>
        <small>{repo.latestCommit.authorName}{repo.latestCommit.sample && ' · Sample'} · <RelativeTime date={repo.latestCommit.date} /></small>
      </div>}
    </article>
  );
};

export default RepoCard;
