import { useState } from 'react';
import { bridge, type SocialProjectView } from '../../bridge.ts';
import type { Lang, Translate } from '../../i18n/index.ts';
import {
  CommentIcon,
  FolderIcon,
  HeartIcon,
  ModalityIcon,
  errorMessage,
  formatFolderStats,
  formatNumber,
  modalityLabel,
} from './shared.tsx';

interface Props {
  projects: SocialProjectView[];
  t: Translate;
  lang: Lang;
  onNewProject: () => void;
  onEditProject: (project: SocialProjectView) => void;
  onMutated: () => Promise<void> | void;
}

export default function MyProjects({
  projects,
  t,
  lang,
  onNewProject,
  onEditProject,
  onMutated,
}: Props) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete(id: string) {
    setBusyId(id);
    setError(null);
    try {
      await bridge.social.deleteProject(id);
      setConfirmId(null);
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="social-my-projects">
      <div className="social-my-bar">
        <button type="button" className="primary" onClick={onNewProject}>
          {t('screen.marketplace.newProject')}
        </button>
      </div>

      {error && (
        <p className="social-error" role="alert">
          {error}
        </p>
      )}

      {projects.length === 0 ? (
        <div className="social-empty">
          <p>{t('screen.marketplace.myProjectsEmpty')}</p>
        </div>
      ) : (
        <ul className="social-my-list">
          {projects.map((pr) => (
            <li key={pr.id} className="social-my-item" data-project-id={pr.id}>
              <div className="social-my-thumb">
                {pr.coverUrl ? (
                  <img src={pr.coverUrl} alt={pr.title} />
                ) : (
                  <ModalityIcon modality={pr.modality} size={24} />
                )}
              </div>

              <div className="social-my-info">
                <div className="social-my-head">
                  <h3 className="social-my-title" dir="auto">
                    {pr.title}
                  </h3>
                  <span className="social-modality-tag">{modalityLabel(pr.modality, t)}</span>
                </div>

                {pr.description && (
                  <p className="social-my-desc" dir="auto">
                    {pr.description}
                  </p>
                )}

                {pr.folder && (
                  <p className="social-folder-line">
                    <FolderIcon />
                    <bdi dir="auto" className="social-folder-name">
                      {pr.folder.name}
                    </bdi>
                    <span aria-hidden="true">·</span>
                    <span>{formatFolderStats(pr.folder.stats, lang, t)}</span>
                  </p>
                )}

                <div className="social-my-meta">
                  <span className="social-card-metric">
                    <HeartIcon filled={pr.likedByMe} />
                    <span>{formatNumber(pr.likeCount, lang)}</span>
                  </span>
                  <span className="social-card-metric">
                    <CommentIcon />
                    <span>{formatNumber(pr.commentCount, lang)}</span>
                  </span>
                </div>
              </div>

              <div className="social-my-actions">
                {confirmId === pr.id ? (
                  <div className="social-confirm-box">
                    <span>{t('screen.marketplace.deleteProjectConfirm')}</span>
                    <div className="social-btn-row">
                      <button
                        type="button"
                        className="social-danger-btn"
                        disabled={busyId === pr.id}
                        onClick={() => handleDelete(pr.id)}
                      >
                        {t('screen.marketplace.confirmDelete')}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === pr.id}
                        onClick={() => setConfirmId(null)}
                      >
                        {t('screen.marketplace.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="social-btn-row">
                    <button type="button" onClick={() => onEditProject(pr)}>
                      {t('screen.marketplace.edit')}
                    </button>
                    <button
                      type="button"
                      className="social-danger-btn"
                      onClick={() => setConfirmId(pr.id)}
                    >
                      {t('screen.marketplace.delete')}
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
