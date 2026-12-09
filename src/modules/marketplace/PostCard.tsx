import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { bridge, type SocialCommentView, type SocialProjectView } from '../../bridge.ts';
import { fill, type Lang, type Translate } from '../../i18n/index.ts';
import {
  Avatar,
  CommentIcon,
  FolderIcon,
  HeartIcon,
  ModalityIcon,
  errorMessage,
  formatFolderStats,
  formatNumber,
  formatRelativeTime,
  modalityLabel,
} from './shared.tsx';

interface Props {
  project: SocialProjectView;
  t: Translate;
  lang: Lang;
  onOpenProfile: (profileId: string) => void;
  onMutated: () => Promise<void> | void;
}

export default function PostCard({ project, t, lang, onOpenProfile, onMutated }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const [allComments, setAllComments] = useState<SocialCommentView[] | null>(null);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [busyLike, setBusyLike] = useState(false);
  const [busyComment, setBusyComment] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const descRef = useRef<HTMLParagraphElement | null>(null);

  // Sync expanded comment list if parent refreshes the project (e.g. after switching profile or adding comment)
  useEffect(() => {
    if (!allComments) return;
    let alive = true;
    bridge.social
      .getComments(project.id)
      .then((list) => {
        if (alive) setAllComments(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [project.id, project.commentCount, project.latestComments]);

  useLayoutEffect(() => {
    const el = descRef.current;
    if (!el || expanded) return;
    setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [project.description, expanded, lang]);

  const comments = allComments ?? project.latestComments;
  const hasMoreComments = allComments === null && project.commentCount > comments.length;

  async function handleToggleLike() {
    if (busyLike) return;
    setBusyLike(true);
    setError(null);
    try {
      await bridge.social.toggleLike(project.id);
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusyLike(false);
    }
  }

  async function handleLoadAllComments() {
    if (loadingComments) return;
    setLoadingComments(true);
    setError(null);
    try {
      const list = await bridge.social.getComments(project.id);
      setAllComments(list);
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setLoadingComments(false);
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    const text = commentText.trim();
    if (!text || busyComment) return;
    setBusyComment(true);
    setError(null);
    try {
      const created = await bridge.social.addComment(project.id, text);
      setCommentText('');
      if (allComments !== null) {
        setAllComments((prev) => (prev ? [...prev, created] : [created]));
      }
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusyComment(false);
    }
  }

  async function handleDeleteComment(commentId: string) {
    setError(null);
    try {
      await bridge.social.deleteComment(commentId);
      if (allComments !== null) {
        setAllComments((prev) => (prev ? prev.filter((c) => c.id !== commentId) : null));
      }
      await onMutated();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <article className="social-post" data-project-id={project.id}>
      <header className="social-post-head">
        <button
          type="button"
          className="social-author-btn"
          onClick={() => onOpenProfile(project.owner.id)}
        >
          <Avatar url={project.owner.avatarUrl} name={project.owner.name} size={40} />
          <span className="social-author-meta">
            <span className="social-author-name" dir="auto">
              <bdi>{project.owner.name}</bdi>
            </span>
            <span className="social-author-sub">
              <bdi dir="ltr">@{project.owner.handle}</bdi>
              <span aria-hidden="true">·</span>
              <time dateTime={project.createdAt}>{formatRelativeTime(project.createdAt, lang)}</time>
            </span>
          </span>
        </button>
        <span className="social-modality-tag">{modalityLabel(project.modality, t)}</span>
      </header>

      {project.coverUrl ? (
        <div className="social-post-cover">
          <img src={project.coverUrl} alt={project.title} />
        </div>
      ) : (
        <div className="social-post-band" aria-hidden="true">
          <ModalityIcon modality={project.modality} size={34} />
        </div>
      )}

      <div className="social-post-body">
        <h3 className="social-post-title" dir="auto">
          {project.title}
        </h3>

        {project.description && (
          <div className="social-post-desc-wrap">
            <p
              ref={descRef}
              className={`social-post-desc${expanded ? '' : ' clamped'}`}
              dir="auto"
            >
              {project.description}
            </p>
            {(clamped || expanded) && (
              <button
                type="button"
                className="social-link-btn"
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? t('screen.marketplace.showLess') : t('screen.marketplace.showMore')}
              </button>
            )}
          </div>
        )}

        {project.tags.length > 0 && (
          <ul className="social-chips">
            {project.tags.map((tag) => (
              <li key={tag} className="social-chip" dir="auto">
                {tag}
              </li>
            ))}
          </ul>
        )}

        {project.folder && (
          <p className="social-folder-line">
            <FolderIcon />
            <bdi dir="auto" className="social-folder-name">
              {project.folder.name}
            </bdi>
            <span aria-hidden="true">·</span>
            <span>{formatFolderStats(project.folder.stats, lang, t)}</span>
          </p>
        )}

        <div className="social-post-actions">
          <button
            type="button"
            className="social-like"
            aria-pressed={project.likedByMe}
            aria-label={project.likedByMe ? t('screen.marketplace.unlike') : t('screen.marketplace.like')}
            disabled={busyLike}
            onClick={handleToggleLike}
          >
            <HeartIcon filled={project.likedByMe} />
            <span className="social-like-count">{formatNumber(project.likeCount, lang)}</span>
          </button>

          <span className="social-comment-stat" aria-label={t('screen.marketplace.commentsLabel')}>
            <CommentIcon />
            <span>{formatNumber(project.commentCount, lang)}</span>
          </span>
        </div>

        <section className="social-comments" aria-label={t('screen.marketplace.commentsLabel')}>
          {hasMoreComments && (
            <button
              type="button"
              className="social-link-btn"
              disabled={loadingComments}
              onClick={handleLoadAllComments}
            >
              {fill(t('screen.marketplace.showAllComments'), {
                count: formatNumber(project.commentCount, lang),
              })}
            </button>
          )}

          {comments.length > 0 && (
            <ul className="social-comment-list">
              {comments.map((c) => (
                <li key={c.id} className="social-comment" data-comment-id={c.id}>
                  <div className="social-comment-head">
                    <button
                      type="button"
                      className="social-comment-author"
                      onClick={() => onOpenProfile(c.author.id)}
                    >
                      <bdi>{c.author.name}</bdi>
                    </button>
                    <time className="social-comment-time" dateTime={c.createdAt}>
                      {formatRelativeTime(c.createdAt, lang)}
                    </time>
                    {c.canDelete && (
                      <button
                        type="button"
                        className="social-comment-del"
                        aria-label={t('screen.marketplace.deleteComment')}
                        title={t('screen.marketplace.deleteComment')}
                        onClick={() => handleDeleteComment(c.id)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <p className="social-comment-text" dir="auto">
                    {c.text}
                  </p>
                </li>
              ))}
            </ul>
          )}

          <form className="social-comment-form" onSubmit={handleAddComment}>
            <input
              type="text"
              className="social-comment-input"
              dir="auto"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder={t('screen.marketplace.commentPlaceholder')}
              aria-label={t('screen.marketplace.commentPlaceholder')}
              maxLength={2000}
              disabled={busyComment}
            />
            <button type="submit" disabled={busyComment || !commentText.trim()}>
              {t('screen.marketplace.send')}
            </button>
          </form>
        </section>

        {error && (
          <p className="social-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </article>
  );
}
