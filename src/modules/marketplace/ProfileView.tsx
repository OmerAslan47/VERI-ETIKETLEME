import { useEffect, useRef, useState } from 'react';
import {
  bridge,
  type SocialLinkKey,
  type SocialProfileView,
  type SocialProjectView,
} from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import PostCard from './PostCard.tsx';
import {
  Avatar,
  CommentIcon,
  ExternalIcon,
  HeartIcon,
  errorMessage,
  formatDate,
  formatNumber,
  modalityLabel,
} from './shared.tsx';

const LINK_ITEMS: { key: SocialLinkKey; labelKey: 'screen.marketplace.field.github' | 'screen.marketplace.field.linkedin' | 'screen.marketplace.field.website' }[] = [
  { key: 'github', labelKey: 'screen.marketplace.field.github' },
  { key: 'linkedin', labelKey: 'screen.marketplace.field.linkedin' },
  { key: 'website', labelKey: 'screen.marketplace.field.website' },
];

interface Props {
  profiles: SocialProfileView[];
  me: string | null;
  selectedId: string;
  projects: SocialProjectView[];
  t: Translate;
  lang: Lang;
  onSelectProfile: (id: string) => void;
  onEditProfile: () => void;
  onMutated: () => Promise<void> | void;
}

export default function ProfileView({
  profiles,
  me,
  selectedId,
  projects,
  t,
  lang,
  onSelectProfile,
  onEditProfile,
  onMutated,
}: Props) {
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const profile = profiles.find((p) => p.id === selectedId) ?? profiles.find((p) => p.id === me) ?? profiles[0] ?? null;
  const openProject = openProjectId ? projects.find((pr) => pr.id === openProjectId) ?? null : null;

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (openProject) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [openProject]);

  if (!profile) return null;

  const isOwn = profile.id === me;
  const personProjects = projects.filter((pr) => pr.ownerId === profile.id);
  const visibleLinks = LINK_ITEMS.filter((item) => Boolean(profile.links[item.key]));

  function handleCloseDialog() {
    setOpenProjectId(null);
    queueMicrotask(() => triggerRef.current?.focus());
  }

  async function handleOpenLink(key: SocialLinkKey) {
    if (!profile) return;
    setError(null);
    try {
      await bridge.social.openLink(profile.id, key);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <section className="social-profile-wrap">
      <div className="social-people" role="group" aria-label={t('screen.marketplace.people')}>
        <span className="social-people-label">{t('screen.marketplace.people')}</span>
        <div className="social-people-list">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              className="social-person-btn"
              aria-pressed={p.id === profile.id}
              onClick={() => onSelectProfile(p.id)}
            >
              <Avatar url={p.avatarUrl} name={p.name} size={28} />
              <span className="social-person-name" dir="auto">
                <bdi>{p.name}</bdi>
              </span>
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="social-error" role="alert">
          {error}
        </p>
      )}

      <div className="social-profile" data-profile-id={profile.id}>
        <aside className="social-profile-aside">
          <div className="social-avatar-frame">
            <span className="social-corner social-corner-tl" aria-hidden="true" />
            <span className="social-corner social-corner-tr" aria-hidden="true" />
            <span className="social-corner social-corner-bl" aria-hidden="true" />
            <span className="social-corner social-corner-br" aria-hidden="true" />
            <Avatar url={profile.avatarUrl} name={profile.name} size={120} />
          </div>

          <div className="social-profile-identity">
            <h2 className="social-profile-name" dir="auto">
              {profile.name}
            </h2>
            <p className="social-profile-handle">
              <bdi dir="ltr">@{profile.handle}</bdi>
            </p>
            {profile.headline && (
              <p className="social-profile-headline" dir="auto">
                {profile.headline}
              </p>
            )}
          </div>

          {isOwn && (
            <button type="button" className="social-edit-profile-btn" onClick={onEditProfile}>
              {t('screen.marketplace.editProfile')}
            </button>
          )}

          {profile.bio && (
            <p className="social-profile-bio" dir="auto">
              {profile.bio}
            </p>
          )}

          {profile.skills.length > 0 && (
            <ul className="social-chips">
              {profile.skills.map((skill) => (
                <li key={skill} className="social-chip" dir="auto">
                  {skill}
                </li>
              ))}
            </ul>
          )}

          {profile.modalities.length > 0 && (
            <div className="social-profile-section">
              <h3>{t('screen.marketplace.workAreas')}</h3>
              <ul className="social-areas">
                {profile.modalities.map((m) => (
                  <li key={m.modality}>
                    <span>{modalityLabel(m.modality, t)}</span>
                    <span className="social-area-count">{formatNumber(m.count, lang)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {visibleLinks.length > 0 && (
            <div className="social-profile-section">
              <h3>{t('screen.marketplace.links')}</h3>
              <div className="social-links">
                {visibleLinks.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="social-ext-link"
                    onClick={() => handleOpenLink(item.key)}
                  >
                    <span>{t(item.labelKey)}</span>
                    <ExternalIcon />
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        <div className="social-profile-main">
          <dl className="social-stats-row">
            <div>
              <dt>{t('screen.marketplace.stats.projects')}</dt>
              <dd>{formatNumber(profile.projectCount, lang)}</dd>
            </div>
            <div>
              <dt>{t('screen.marketplace.stats.likes')}</dt>
              <dd>{formatNumber(profile.likesReceived, lang)}</dd>
            </div>
            <div>
              <dt>{t('screen.marketplace.stats.comments')}</dt>
              <dd>{formatNumber(profile.commentsReceived, lang)}</dd>
            </div>
          </dl>

          {personProjects.length === 0 ? (
            <p className="social-muted">{t('screen.marketplace.noProjects')}</p>
          ) : (
            <div className="social-project-grid">
              {personProjects.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  className="social-project-card"
                  data-project-id={pr.id}
                  onClick={(e) => {
                    triggerRef.current = e.currentTarget;
                    setOpenProjectId(pr.id);
                  }}
                >
                  <div className="social-card-top">
                    <h3 className="social-card-title" dir="auto">
                      {pr.title}
                    </h3>
                    <span className="social-modality-tag">{modalityLabel(pr.modality, t)}</span>
                  </div>
                  {pr.description && (
                    <p className="social-card-desc" dir="auto">
                      {pr.description}
                    </p>
                  )}
                  {pr.tags.length > 0 && (
                    <ul className="social-chips">
                      {pr.tags.slice(0, 5).map((tag) => (
                        <li key={tag} className="social-chip" dir="auto">
                          {tag}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="social-card-foot">
                    <span className="social-card-metric">
                      <HeartIcon filled={pr.likedByMe} />
                      <span>{formatNumber(pr.likeCount, lang)}</span>
                    </span>
                    <span className="social-card-metric">
                      <CommentIcon />
                      <span>{formatNumber(pr.commentCount, lang)}</span>
                    </span>
                    <span className="social-card-date">
                      {fill(t('screen.marketplace.updatedAt'), { date: formatDate(pr.updatedAt, lang) })}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <dialog
        ref={dialogRef}
        className="social-dialog social-post-dialog"
        onClose={handleCloseDialog}
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current?.close();
        }}
      >
        {openProject && (
          <div className="social-dialog-inner">
            <div className="social-dialog-bar">
              <button type="button" onClick={() => dialogRef.current?.close()}>
                {t('screen.marketplace.close')}
              </button>
            </div>
            <PostCard
              project={openProject}
              t={t}
              lang={lang}
              onOpenProfile={(pid) => {
                dialogRef.current?.close();
                onSelectProfile(pid);
              }}
              onMutated={onMutated}
            />
          </div>
        )}
      </dialog>
    </section>
  );
}
