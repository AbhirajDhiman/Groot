import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen } from 'lucide-react';
import axios from 'axios';
import { useAuth } from '../../authContext';
import { API_BASE_URL, authHeaders, avatarUrl } from '../../config/api';
import PageLayout from '../PageLayout';
import { Avatar, Button, EmptyState, Skeleton } from '../ui';
import RepoCard from '../dashboard/RepoCard';
import RecentProfileCommits from './RecentProfileCommits';
import ChangePassword from './ChangePassword';
import ProfilePhoto from './ProfilePhoto';
import HeatMapProfile from './HeatMap';
import './profile.css';
import '../dashboard/dashboard.css';

const Profile = () => {
  const [userDetails, setUserDetails] = useState({ username: 'Developer', email: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { currentUser: userId } = useAuth();

  useEffect(() => {
    const fetchUserDetails = async () => {
      if (userId) {
        try {
          const response = await axios.get(`${API_BASE_URL}/userProfile/${userId}`, { headers: authHeaders() });
          setUserDetails(response.data);
        } catch (err) {
          console.error('Cannot fetch user details: ', err);
          setError('Could not load your profile. Please try again.');
        } finally {
          setLoading(false);
        }
      } else {
        setLoading(false);
      }
    };
    fetchUserDetails();
  }, [userId]);

  const repos = userDetails.repositories || [];
  const following = userDetails.followedUsers || [];

  return (
    <PageLayout>
      {error ? <p role="alert">{error}</p> : loading ? (
        /* Loading skeleton */
        <div className="profile-layout">
          <div className="profile-sidebar profile-sidebar-skeleton">
            <Skeleton variant="avatar-lg" style={{ width: 120, height: 120 }} />
            <Skeleton variant="heading" width="70%" />
            <Skeleton variant="text" width="55%" />
            <Skeleton variant="text" width="40%" />
          </div>
          <div className="profile-main">
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {[...Array(3)].map((_, i) => (
                <div
                  key={i}
                  style={{
                    padding: '20px 24px',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-lg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  <Skeleton variant="heading" width="50%" />
                  <Skeleton variant="text" width="80%" />
                  <Skeleton variant="text-sm" width="30%" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="profile-layout">
          {/* ---- Sidebar ---- */}
          <aside className="profile-sidebar">
            <div className="profile-avatar-wrapper">
              <Avatar name={userDetails.username} size="2xl" src={avatarUrl(userDetails._id, userDetails.avatarVersion)} />
              <ProfilePhoto onUploaded={(avatarVersion) => {
                setUserDetails((user) => ({ ...user, avatarVersion }));
                window.dispatchEvent(new CustomEvent('groot:avatar', { detail: avatarVersion }));
              }} />
            </div>

            <div className="profile-info">
              <h1 className="profile-username">{userDetails.username}</h1>
              {userDetails.email && (
                <p className="profile-email">{userDetails.email}</p>
              )}
            </div>

            <div className="profile-stats">
              <div className="profile-stat">
                <span className="profile-stat__value">{repos.length}</span>
                <span className="profile-stat__label">Repositories</span>
              </div>
              <div className="profile-stat">
                <span className="profile-stat__value">{following.length}</span>
                <span className="profile-stat__label">Following</span>
              </div>
            </div>

            <ChangePassword userId={userId} />
          </aside>

          {/* ---- Main content ---- */}
          <div className="profile-main">
            {/* Activity heatmap */}
            <section aria-label="Recent activity">
              <h2 className="profile-section-title">Activity</h2>
              <div className="profile-heatmap-card">
                <HeatMapProfile />
              </div>
            </section>

            <RecentProfileCommits />

            {/* Repositories */}
            <section aria-label="Repositories">
              <h2 className="profile-section-title">
                Repositories ({repos.length})
              </h2>

              {repos.length === 0 ? (
                <EmptyState
                  icon={<BookOpen size={40} />}
                  title="No repositories yet"
                  description="Create your first Groot repository."
                  action={
                    <Link to="/create">
                      <Button variant="primary">Create repository</Button>
                    </Link>
                  }
                />
              ) : (
                <div className="profile-repos">
                  {repos.map((repo, i) => (
                    <RepoCard key={repo._id || i} repo={repo} />
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </PageLayout>
  );
};

export default Profile;
