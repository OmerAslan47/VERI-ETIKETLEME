import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  bridge,
  type SocialModality,
  type SocialProjectView,
} from '../../bridge.ts';
import type { Lang, Translate } from '../../i18n/index.ts';
import {
  FolderIcon,
  SOCIAL_MODALITIES,
  errorMessage,
  formatFolderStats,
  modalityLabel,
  parseCsvTokens,
} from './shared.tsx';

interface Props {
  open: boolean;
  project: SocialProjectView | null;
  t: Translate;
  lang: Lang;
  onClose: () => void;
  onMutated: () => Promise<void> | void;
}

export default function ProjectForm({ open, project, t, lang, onClose, onMutated }: Props) {
  const [saved, setSaved] = useState<SocialProjectView | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [modality, setModality] = useState<SocialModality>('image-2d');
  const [tagsText, setTagsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaved(project);
    setTitle(project?.title ?? '');
    setDescription(project?.description ?? '');
    setModality(project?.modality ?? 'image-2d');
    setTagsText(project?.tags.join(', ') ?? '');
    setError(null);
  }, [open, project]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const tags = parseCsvTokens(tagsText);

  function currentInput() {
    return {
      title: title.trim(),
      description: description.trim(),
      modality,
      tags,
    };
  }

  /** Ensures the project exists on disk before attaching a cover or folder. */
  async function ensureProject(): Promise<SocialProjectView> {
    if (saved) {
      // If modality changed before linking a folder, persist it first so the backend uses the right lister.
      if (saved.modality !== modality) {
        const updated = await bridge.social.updateProject(saved.id, currentInput());
        setSaved(updated);
        return updated;
      }
      return saved;
    }
    const created = await bridge.social.createProject(currentInput());
    setSaved(created);
    await onMutated();
    return created;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (saved) {
        await bridge.social.updateProject(saved.id, currentInput());
      } else {
        await bridge.social.createProject(currentInput());
      }
      await onMutated();
      dialogRef.current?.close();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handlePickCover() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const target = await ensureProject();
      const url = await bridge.social.pickCover(target.id);
      if (url) {
        setSaved((prev) => (prev ? { ...prev, coverUrl: url } : target));
        await onMutated();
      }
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveCover() {
    if (!saved || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await bridge.social.removeCover(saved.id);
      setSaved(updated);
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkFolder() {
    if (busy || modality === 'other') return;
    setBusy(true);
    setError(null);
    try {
      const target = await ensureProject();
      const updated = await bridge.social.linkFolder(target.id);
      if (updated) {
        setSaved(updated);
        await onMutated();
      }
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleRefreshStats() {
    if (!saved || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await bridge.social.refreshStats(saved.id);
      setSaved(updated);
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlinkFolder() {
    if (!saved || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await bridge.social.unlinkFolder(saved.id);
      setSaved(updated);
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="social-dialog"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) dialogRef.current?.close();
      }}
    >
      <div className="social-dialog-inner">
        <div className="social-dialog-head">
          <h2>
            {project
              ? t('screen.marketplace.editProjectTitle')
              : t('screen.marketplace.createProjectTitle')}
          </h2>
        </div>

        <form className="social-form" onSubmit={handleSubmit}>
          <label className="social-field">
            <span>{t('screen.marketplace.field.title')}</span>
            <input
              type="text"
              name="title"
              dir="auto"
              required
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
            />
          </label>

          <label className="social-field">
            <span>{t('screen.marketplace.field.modality')}</span>
            <select
              name="modality"
              value={modality}
              onChange={(e) => setModality(e.target.value as SocialModality)}
              disabled={busy}
            >
              {SOCIAL_MODALITIES.map((m) => (
                <option key={m} value={m}>
                  {modalityLabel(m, t)}
                </option>
              ))}
            </select>
          </label>

          <label className="social-field">
            <span>{t('screen.marketplace.field.description')}</span>
            <textarea
              name="description"
              dir="auto"
              rows={4}
              maxLength={5000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={busy}
            />
          </label>

          <label className="social-field">
            <span>{t('screen.marketplace.field.tags')}</span>
            <input
              type="text"
              name="tags"
              dir="auto"
              placeholder={t('screen.marketplace.field.tagsPlaceholder')}
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              disabled={busy}
            />
            {tags.length > 0 && (
              <ul className="social-chips">
                {tags.map((tag) => (
                  <li key={tag} className="social-chip" dir="auto">
                    {tag}
                  </li>
                ))}
              </ul>
            )}
          </label>

          <div className="social-attach-box">
            <span className="social-field-label">{t('screen.marketplace.cover')}</span>
            {saved?.coverUrl && (
              <div className="social-cover-preview">
                <img src={saved.coverUrl} alt={title} />
              </div>
            )}
            <div className="social-btn-row">
              <button type="button" disabled={busy} onClick={handlePickCover}>
                {t('screen.marketplace.pickCover')}
              </button>
              {saved?.coverUrl && (
                <button type="button" disabled={busy} onClick={handleRemoveCover}>
                  {t('screen.marketplace.removeCover')}
                </button>
              )}
            </div>
          </div>

          <div className="social-attach-box">
            <span className="social-field-label">{t('screen.marketplace.folder')}</span>
            {modality === 'other' ? (
              <p className="social-muted">{t('screen.marketplace.folderNotAvailable')}</p>
            ) : (
              <>
                {saved?.folder && (
                  <p className="social-folder-line">
                    <FolderIcon />
                    <bdi dir="auto" className="social-folder-name">
                      {saved.folder.name}
                    </bdi>
                    <span aria-hidden="true">·</span>
                    <span>{formatFolderStats(saved.folder.stats, lang, t)}</span>
                  </p>
                )}
                <div className="social-btn-row">
                  <button type="button" disabled={busy} onClick={handleLinkFolder}>
                    {t('screen.marketplace.linkFolder')}
                  </button>
                  {saved?.folder && (
                    <>
                      <button type="button" disabled={busy} onClick={handleRefreshStats}>
                        {t('screen.marketplace.refreshStats')}
                      </button>
                      <button type="button" disabled={busy} onClick={handleUnlinkFolder}>
                        {t('screen.marketplace.unlinkFolder')}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>

          {error && (
            <p className="social-error" role="alert">
              {error}
            </p>
          )}

          <div className="social-form-actions">
            <div className="social-form-submit">
              <button type="button" disabled={busy} onClick={() => dialogRef.current?.close()}>
                {t('screen.marketplace.cancel')}
              </button>
              <button type="submit" className="primary" disabled={busy}>
                {saved ? t('screen.marketplace.save') : t('screen.marketplace.create')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
}
