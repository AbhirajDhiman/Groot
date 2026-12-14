import React, { useRef, useState } from 'react';
import axios from 'axios';
import { Camera } from 'lucide-react';
import { API_BASE_URL, authHeaders } from '../../config/api';
import { Button } from '../ui';

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

async function preparePhoto(file) {
  if (!imageTypes.includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG, or WebP image under 12 MB.');
  }

  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const size = Math.min(image.width, image.height);
    canvas.width = canvas.height = Math.min(size, 512);
    canvas.getContext('2d').drawImage(image, (image.width - size) / 2, (image.height - size) / 2,
      size, size, 0, 0, canvas.width, canvas.height);
    const result = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.88));
    if (!result || result.size > 1024 * 1024) throw new Error('Could not prepare this image for upload.');
    return result;
  } finally {
    image.close();
  }
}

export default function ProfilePhoto({ onUploaded }) {
  const picker = useRef(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function upload(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const image = await preparePhoto(file);
      const { data } = await axios.put(`${API_BASE_URL}/me/avatar`, image, {
        headers: { ...authHeaders(), 'Content-Type': image.type },
      });
      onUploaded(data.avatarVersion);
      setMessage('Profile photo updated.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not update your photo.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="profile-avatar-upload">
      <input ref={picker} type="file" accept={imageTypes.join(',')} onChange={upload} aria-label="Choose a profile photo" hidden />
      <Button size="sm" variant="secondary" disabled={saving} onClick={() => picker.current.click()}>
        <Camera size={15} aria-hidden="true" /> {saving ? 'Uploading…' : 'Change photo'}
      </Button>
      {message && <small role="status">{message}</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
