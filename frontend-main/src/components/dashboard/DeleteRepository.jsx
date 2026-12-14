import React, { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import axios from 'axios';
import { API_BASE_URL, authHeaders } from '../../config/api';
import { Button, Input } from '../ui';

export default function DeleteRepository({ repository, disabled }) {
  const dialog = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  const navigate = useNavigate();
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const phrase = `delete ${repository.name}`;

  function openDialog() {
    setConfirmation('');
    setError('');
    dialog.current.showModal();
  }

  async function confirmDelete(event) {
    event.preventDefault();
    if (working || confirmation !== phrase) return;
    setWorking(true);
    setError('');
    try {
      const { data } = await axios.delete(`${API_BASE_URL}/repo/delete/${repository._id}`, {
        headers: authHeaders(),
        data: { confirmation },
        timeout: 15000,
      });
      navigate('/dashboard', {
        replace: true,
        state: { deletedRepository: repository.name, cleanupIncomplete: data.cleanupIncomplete },
      });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not confirm deletion. Refresh before trying again.');
      setWorking(false);
    }
  }

  return (
    <div className="repository-detail__delete">
      <Button variant="danger" size="sm" onClick={openDialog} disabled={disabled}>
        <Trash2 size={15} aria-hidden="true" /> Delete repository
      </Button>
      <dialog ref={dialog} className="repository-delete-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
        onCancel={(event) => { if (working) event.preventDefault(); }}>
        <form onSubmit={confirmDelete}>
          <h2 id={titleId}>Delete {repository.name}?</h2>
          <p id={descriptionId}>This permanently removes the Groot repository, its commits, issues, and collaborator access.</p>
          <p>Type <code>{phrase}</code> to confirm.</p>
          <Input label="Confirmation phrase" value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" autoCapitalize="none"
            spellCheck={false} disabled={working} />
          {error && <p role="alert">{error}</p>}
          <div className="repository-detail__actions">
            <Button type="button" variant="secondary" onClick={() => dialog.current.close()} disabled={working}>Cancel</Button>
            <Button variant="danger" type="submit" disabled={confirmation !== phrase} loading={working}>Delete permanently</Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
