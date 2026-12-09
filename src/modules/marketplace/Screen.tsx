import { useCallback, useEffect, useState } from 'react';
import { PlannedSlots } from '../../Placeholder.tsx';
import {
  bridge,
  type SocialProfileView,
  type SocialProjectView,
  type SocialSort,
} from '../../bridge.ts';
import { moduleKey } from '../../i18n/index.ts';
import type { ScreenProps } from '../../screens.ts';
import Feed from './Feed.tsx';
import MyProjects from './MyProjects.tsx';
import ProfileForm from './ProfileForm.tsx';
import ProfileView from './ProfileView.tsx';
import ProjectForm from './ProjectForm.tsx';
import manifest from './index.ts';
import { Avatar, LocalInfoIcon, errorMessage } from './shared.tsx';

const IMPLEMENTED_SLOTS = ['feed', 'profile', 'my-datasets'] as const;
type ActiveSlot = (typeof IMPLEMENTED_SLOTS)[number];

export default function Screen({ t, lang }: ScreenProps) {
  const [slot, setSlot] = useState<ActiveSlot>('feed');
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<SocialProfileView[]>([]);
  const [recovered, setRecovered] = useState(false);
  const [sort, setSort] = useState<SocialSort>('new');
  const [projects, setProjects] = useState<SocialProjectView[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [profileDialogMode, setProfileDialogMode] = useState<'create' | 'edit' | null>(null);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<SocialProjectView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(
    async (sortMode: SocialSort) => {
      try {
        const [st, list] = await Promise.all([
          bridge.social.getState(),
          bridge.social.listProjects({ sort: sortMode }),
        ]);
        setMe(st.me);
        setProfiles(st.profiles);
        if (st.recovered) setRecovered(true);
        setProjects(list);
        setSelectedProfileId((prev) => {
          if (prev && st.profiles.some((p) => p.id === prev)) return prev;
          return st.me ?? st.profiles[0]?.id ?? '';
        });
        setError(null);
      } catch (err) {
        setError(errorMessage(err, t));
      } finally {
        setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void loadAll(sort);
  }, [loadAll, sort]);

  const activeProfile = profiles.find((p) => p.id === me) ?? null;
  const myProjects = me ? projects.filter((pr) => pr.ownerId === me) : [];

  async function handleSwitchProfile(id: string) {
    setError(null);
    try {
      await bridge.social.switchProfile(id);
      setSelectedProfileId(id);
      await loadAll(sort);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  function handleOpenProfile(profileId: string) {
    setSelectedProfileId(profileId);
    setSlot('profile');
  }

  return (
    <article className="editor-screen social-screen">
      <header className="social-header">
        <div className="social-header-row">
          <div className="social-header-left">
            <h1>
              <span aria-hidden="true">{manifest.icon}</span> {t(moduleKey(manifest.id, 'title'))}
            </h1>
            {profiles.length > 0 && (
              <nav className="slot-tabs" role="tablist" aria-label={t(moduleKey(manifest.id, 'title'))}>
                {IMPLEMENTED_SLOTS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={slot === id}
                    onClick={() => setSlot(id)}
                  >
                    {t(moduleKey(manifest.id, `slot.${id}`))}
                  </button>
                ))}
              </nav>
            )}
          </div>

          {activeProfile && (
            <div className="social-identity">
              <Avatar url={activeProfile.avatarUrl} name={activeProfile.name} size={28} />
              <span className="social-identity-handle">
                <bdi dir="ltr">@{activeProfile.handle}</bdi>
              </span>
              <select
                aria-label={t('screen.marketplace.switchProfile')}
                value={activeProfile.id}
                onChange={(e) => handleSwitchProfile(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (@{p.handle})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="social-new-profile-btn"
                onClick={() => setProfileDialogMode('create')}
              >
                {t('screen.marketplace.newProfile')}
              </button>
            </div>
          )}
        </div>

        <p className="social-local-notice">
          <LocalInfoIcon />
          <span>{t('screen.marketplace.localNotice')}</span>
        </p>

        {recovered && (
          <p className="social-warning" role="status">
            {t('screen.marketplace.recoveredNotice')}
          </p>
        )}

        {error && (
          <p className="social-error" role="alert">
            {error}
          </p>
        )}
      </header>

      {loading ? (
        <p className="social-muted">{t('screen.marketplace.loading')}</p>
      ) : profiles.length === 0 ? (
        <ProfileForm
          mode="onboarding"
          open={true}
          t={t}
          onSaved={async (saved) => {
            setSelectedProfileId(saved.id);
            await loadAll(sort);
          }}
        />
      ) : (
        <>
          {slot === 'feed' && (
            <Feed
              projects={projects}
              sort={sort}
              loading={loading}
              t={t}
              lang={lang}
              onSortChange={setSort}
              onOpenProfile={handleOpenProfile}
              onGoMyProjects={() => setSlot('my-datasets')}
              onMutated={() => loadAll(sort)}
            />
          )}

          {slot === 'profile' && (
            <ProfileView
              profiles={profiles}
              me={me}
              selectedId={selectedProfileId || me || ''}
              projects={projects}
              t={t}
              lang={lang}
              onSelectProfile={setSelectedProfileId}
              onEditProfile={() => setProfileDialogMode('edit')}
              onMutated={() => loadAll(sort)}
            />
          )}

          {slot === 'my-datasets' && (
            <MyProjects
              projects={myProjects}
              t={t}
              lang={lang}
              onNewProject={() => {
                setEditingProject(null);
                setProjectDialogOpen(true);
              }}
              onEditProject={(pr) => {
                setEditingProject(pr);
                setProjectDialogOpen(true);
              }}
              onMutated={() => loadAll(sort)}
            />
          )}
        </>
      )}

      <ProfileForm
        mode={profileDialogMode ?? 'create'}
        open={profileDialogMode !== null}
        profile={profileDialogMode === 'edit' ? activeProfile : null}
        t={t}
        onClose={() => setProfileDialogMode(null)}
        onSaved={async (saved) => {
          setProfileDialogMode(null);
          setSelectedProfileId(saved.id);
          await loadAll(sort);
        }}
        onAvatarChanged={() => loadAll(sort)}
        onDeleted={async () => {
          setProfileDialogMode(null);
          await loadAll(sort);
        }}
      />

      <ProjectForm
        open={projectDialogOpen}
        project={editingProject}
        t={t}
        lang={lang}
        onClose={() => {
          setProjectDialogOpen(false);
          setEditingProject(null);
        }}
        onMutated={() => loadAll(sort)}
      />

      <section className="social-planned">
        <PlannedSlots manifest={manifest} t={t} ready={IMPLEMENTED_SLOTS} />
      </section>
    </article>
  );
}
