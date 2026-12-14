import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { FileText, GitCommitHorizontal } from 'lucide-react';
import { authHeaders } from '../../config/api';
import { Button, Input, Textarea } from '../ui';
import RelativeTime from '../ui/RelativeTime';

const blank = { path: '', message: '', text: '', baseCommitId: null };

export default function RepositoryActivity({ endpoint, canCommit, legacyFiles, issues }) {
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState('');
  const [form, setForm] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null);
  const pendingCommit = useRef(null);
  const [preview, setPreview] = useState(null);
  const [previewPath, setPreviewPath] = useState('');
  const [previewError, setPreviewError] = useState('');
  const refreshRequest = useRef(null);
  const previewRequest = useRef(null);

  async function refresh() {
    refreshRequest.current?.abort();
    refreshRequest.current = new AbortController();
    try {
      const { data } = await axios.get(`${endpoint}/commits`, {
        headers: authHeaders(), signal: refreshRequest.current.signal,
      });
      setHistory(data);
      setHistoryError('');
    } catch (err) {
      if (!axios.isCancel(err)) {
        if (err.response?.status === 404) setHistory(null);
        setHistoryError('Could not load repository commits.');
      }
    }
  }

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    return () => {
      refreshRequest.current?.abort();
      previewRequest.current?.abort();
      window.removeEventListener('focus', refresh);
      clearInterval(timer);
    };
  }, [endpoint]);

  async function readFile(id, path) {
    previewRequest.current?.abort();
    previewRequest.current = new AbortController();
    setPreview(null);
    setPreviewError('');
    try {
      const { data } = await axios.get(`${endpoint}/commits/${id}`, {
        headers: authHeaders(), signal: previewRequest.current.signal,
      });
      setPreview(data);
      setPreviewPath(path || data.changes[0]?.path);
    } catch (err) {
      if (!axios.isCancel(err)) setPreviewError('Could not open this revision.');
    }
  }

  async function commit(event) {
    event.preventDefault();
    if (working) return;
    setError('');
    setConflict(null);
    setWorking(true);
    const fingerprint = JSON.stringify(form);
    if (pendingCommit.current?.fingerprint !== fingerprint) {
      pendingCommit.current = { fingerprint, requestId: crypto.randomUUID() };
    }
    try {
      const { data } = await axios.post(`${endpoint}/commits`, {
        ...form, requestId: pendingCommit.current.requestId,
      }, { headers: authHeaders(), timeout: 15000 });
      pendingCommit.current = null;
      setForm(null);
      try {
        localStorage.setItem('groot:lastCommit', data._id);
      } catch {
        // History is already saved. Other tabs also refresh on focus.
      }
      await refresh();
    } catch (err) {
      const details = err.response?.data;
      if (details?.code === 'FILE_CONFLICT') {
        setConflict(details.files?.[0] || null);
        refresh();
      }
      setError(err.response?.status === 401
        ? 'Your session expired. Sign in again to continue.'
        : details?.error || 'Could not confirm the save. Retry to check the same commit.');
    } finally {
      setWorking(false);
    }
  }

  function setField(event) {
    const { name, value } = event.target;
    if (name === 'path') {
      setConflict(null);
      setError('');
    }
    setForm((previous) => ({
      ...previous, [name]: value, baseCommitId: name === 'path' ? null : previous.baseCommitId,
    }));
  }

  const selectedFile = preview?.changes.find((file) => file.path === previewPath);

  return (
    <div className="repository-detail__activity">
      <section className="repository-detail__panel">
        <div className="repository-detail__section-heading">
          <h2><GitCommitHorizontal size={18} aria-hidden="true" /> Recent commits</h2>
          {canCommit && !form && <Button size="sm" onClick={() => { setError(''); setConflict(null); setForm(blank); }}>New commit</Button>}
        </div>
        {form && <form className="repository-detail__form" onSubmit={commit}>
          <Input id="commit-path" name="path" label="File path" placeholder="docs/notes.md" value={form.path} onChange={setField} required maxLength={160} disabled={working} />
          <Textarea id="commit-text" name="text" label="File contents" value={form.text} onChange={setField} maxLength={50000} rows={6} disabled={working} mono />
          <Input id="commit-message" name="message" label="Commit message" value={form.message} onChange={setField} maxLength={120} required disabled={working} />
          {error && <p role="alert">{error}</p>}
          {conflict?.latestCommitId && <div className="repository-detail__conflict">
            <p>Your draft is still in the editor. Compare it with the latest version and merge any changes you want to keep.</p>
            {preview?._id === conflict.latestCommitId && previewPath === conflict.path ? (
              <>
                <pre aria-label="Latest file contents">{selectedFile?.text ?? 'Preview unavailable.'}</pre>
                <Button type="button" size="sm" variant="secondary" disabled={working} onClick={() => {
                  setForm((previous) => ({ ...previous, baseCommitId: conflict.latestCommitId }));
                  setConflict(null);
                  setError('');
                }}>Use latest revision as base</Button>
              </>
            ) : <Button type="button" size="sm" variant="secondary" disabled={working}
              onClick={() => readFile(conflict.latestCommitId, conflict.path)}>View latest version</Button>}
          </div>}
          <div className="repository-detail__actions">
            <Button type="submit" size="sm" disabled={working || !form.message.trim() || !form.path.trim()}>{working ? 'Saving…' : 'Commit file'}</Button>
            <Button type="button" size="sm" variant="secondary" disabled={working} onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </form>}
        {historyError && <p role="alert">{historyError}</p>}
        {!history && !historyError && <p role="status">Loading commits…</p>}
        {history?.commits.length === 0 && <p>No commits yet.</p>}
        {history?.commits.length > 0 && <ol className="repository-detail__entries">
          {history.commits.map((entry) => (
            <li key={entry._id} className="repository-detail__commit">
              <div>
                <button type="button" className="repository-detail__text-button" onClick={() => readFile(entry._id)}>{entry.message}</button>
                <small>{entry.authorName}{entry.sample && ' · Sample'} · <RelativeTime date={entry.date} /></small>
              </div>
              <code>{entry._id.slice(-7)}</code>
            </li>
          ))}
        </ol>}
        {history?.commits.length === 30 && <small>Showing the latest 30 commits.</small>}
      </section>

      <section className="repository-detail__panel">
        <h2><FileText size={18} aria-hidden="true" /> Files</h2>
        {history && !history.files.length && !legacyFiles?.length && <p>No saved files yet.</p>}
        <ul className="repository-detail__entries">
          {history?.files.map((file) => (
            <li key={file._id}><button type="button" className="repository-detail__text-button" onClick={() => readFile(file.commitId, file._id)}>{file._id}</button></li>
          ))}
          {legacyFiles?.map((file, index) => <li key={index}>{file}</li>)}
        </ul>
        {previewError && <p role="alert">{previewError}</p>}
        {preview && <div className="repository-detail__preview" aria-label="Selected revision">
          <div className="repository-detail__section-heading">
            <strong>{previewPath}</strong>
            <div className="repository-detail__actions">
              {canCommit && selectedFile?.text != null && history?.files.some((file) => file.commitId === preview._id && file._id === previewPath) && !form &&
                <Button size="sm" variant="secondary" onClick={() => setForm({ ...blank, path: previewPath, text: selectedFile.text, baseCommitId: preview._id })}>Edit file</Button>}
              <Button size="sm" variant="secondary" onClick={() => setPreview(null)}>Close</Button>
            </div>
          </div>
          <small>{preview.message} · {preview.authorName} · <RelativeTime date={preview.date} /></small>
          {preview.changes.length > 1 && <label>
            File in this commit <select value={previewPath} onChange={(event) => setPreviewPath(event.target.value)}>
              {preview.changes.map((file) => <option key={file.path}>{file.path}</option>)}
            </select>
          </label>}
          <pre>{selectedFile?.text == null ? 'Preview unavailable for this file.' : selectedFile.text || '(Empty file)'}</pre>
        </div>}
      </section>

      <details className="repository-detail__panel">
        <summary>Issues ({issues.length})</summary>
        {issues.length ? <ul className="repository-detail__entries">
          {issues.map((issue) => <li key={issue._id}>{issue.title} · {issue.status}</li>)}
        </ul> : <p>No issues yet.</p>}
      </details>
    </div>
  );
}
