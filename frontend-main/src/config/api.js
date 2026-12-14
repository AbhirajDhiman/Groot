export const API_BASE_URL = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '');

export function authHeaders() {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function avatarUrl(id, version) {
  return id && version ? `${API_BASE_URL}/users/${id}/avatar?v=${version}` : undefined;
}
