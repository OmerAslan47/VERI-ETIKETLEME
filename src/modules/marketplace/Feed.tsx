import type { SocialProjectView, SocialSort } from '../../bridge.ts';
import type { Lang, Translate } from '../../i18n/index.ts';
import PostCard from './PostCard.tsx';

interface Props {
  projects: SocialProjectView[];
  sort: SocialSort;
  loading: boolean;
  t: Translate;
  lang: Lang;
  onSortChange: (sort: SocialSort) => void;
  onOpenProfile: (profileId: string) => void;
  onGoMyProjects: () => void;
  onMutated: () => Promise<void> | void;
}

export default function Feed({
  projects,
  sort,
  loading,
  t,
  lang,
  onSortChange,
  onOpenProfile,
  onGoMyProjects,
  onMutated,
}: Props) {
  return (
    <section className="social-feed">
      <div className="social-feed-bar" role="group" aria-label={t('screen.marketplace.sort.label')}>
        <button
          type="button"
          className="social-sort-btn"
          aria-pressed={sort === 'new'}
          onClick={() => onSortChange('new')}
        >
          {t('screen.marketplace.sort.new')}
        </button>
        <button
          type="button"
          className="social-sort-btn"
          aria-pressed={sort === 'top'}
          onClick={() => onSortChange('top')}
        >
          {t('screen.marketplace.sort.top')}
        </button>
      </div>

      {loading && projects.length === 0 ? (
        <p className="social-muted">{t('screen.marketplace.loading')}</p>
      ) : projects.length === 0 ? (
        <div className="social-empty">
          <p>{t('screen.marketplace.feedEmpty')}</p>
          <button type="button" className="primary" onClick={onGoMyProjects}>
            {t('screen.marketplace.goMyProjects')}
          </button>
        </div>
      ) : (
        <div className="social-feed-list">
          {projects.map((project) => (
            <PostCard
              key={project.id}
              project={project}
              t={t}
              lang={lang}
              onOpenProfile={onOpenProfile}
              onMutated={onMutated}
            />
          ))}
        </div>
      )}
    </section>
  );
}
