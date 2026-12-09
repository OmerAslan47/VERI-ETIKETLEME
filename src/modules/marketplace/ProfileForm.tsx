import { useEffect, useRef, useState, type FormEvent } from 'react';
import { bridge, type SocialProfileLinks, type SocialProfileView } from '../../bridge.ts';
import type { Translate } from '../../i18n/index.ts';
import { Avatar, errorMessage, parseCsvTokens } from './shared.tsx';

interface Props {
  mode: 'onboarding' | 'create' | 'edit';
  open: boolean;
  profile?: SocialProfileView | null;
  t: Translate;
  onClose?: () => void;
  onSaved: (saved: SocialProfileView) => Promise<void> | void;
  onAvatarChanged?: () => Promise<void> | void;
  onDeleted?: () => Promise<void> | void;
}

export default function ProfileForm({
  mode,
  open,
  profile,
  t,
  onClose,
  onSaved,
  onAvatarChanged,
  onDeleted,
}: Props) {
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [headline, setHeadline] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [bio, setBio] = useState('');
  const [github, setGithub] = useState('');
  const [linkedin, setLinkedin] = useState('');
  const [website, setWebsite] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const initKeyRef = useRef<string>('');

  useEffect(() => {
    if (!open) {
      initKeyRef.current = '';
      return;
    }
    const key = `${mode}:${profile?.id ?? ''}`;
    if (initKeyRef.current === key) {
      if (mode === 'edit' && profile) setAvatarUrl(profile.avatarUrl);
      return;
    }
    initKeyRef.current = key;
    if (mode === 'edit' && profile) {
      setName(profile.name);
      setHandle(profile.handle);
      setHeadline(profile.headline);
      setSkillsText(profile.skills.join(', '));
      setBio(profile.bio);
      setGithub(profile.links.github ?? '');
      setLinkedin(profile.links.linkedin ?? '');
      setWebsite(profile.links.website ?? '');
      setAvatarUrl(profile.avatarUrl);
    } else {
      setName('');
      setHandle('');
      setHeadline('');
      setSkillsText('');
      setBio('');
      setGithub('');
      setLinkedin('');
      setWebsite('');
      setAvatarUrl(null);
    }
    setConfirmDelete(false);
    setError(null);
  }, [open, mode, profile]);

  useEffect(() => {
    if (mode === 'onboarding') return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, mode]);

  const skillChips = parseCsvTokens(skillsText);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const links: SocialProfileLinks = {};
    if (github.trim()) links.github = github.trim();
    if (linkedin.trim()) links.linkedin = linkedin.trim();
    if (website.trim()) links.website = website.trim();

    const payload = {
      name: name.trim(),
      handle: handle.trim(),
      headline: headline.trim(),
      bio: bio.trim(),
      skills: skillChips,
      links,
    };
    try {
      const saved =
        mode === 'edit'
          ? await bridge.social.updateProfile(payload)
          : await bridge.social.createProfile(payload);
      await onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handlePickAvatar() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const url = await bridge.social.pickAvatar();
      if (url) {
        setAvatarUrl(url);
        await onAvatarChanged?.();
      }
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveAvatar() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.social.removeAvatar();
      setAvatarUrl(null);
      await onAvatarChanged?.();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProfile() {
    if (!profile || busy) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.social.deleteProfile(profile.id);
      await onDeleted?.();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  }

  const formBody = (
    <form className="social-form" onSubmit={handleSubmit}>
      {mode === 'edit' && (
        <div className="social-media-row">
          <Avatar url={avatarUrl} name={name || profile?.name || '?'} size={40} />
          <div className="social-media-actions">
            <span className="social-field-label">{t('screen.marketplace.avatar')}</span>
            <div className="social-btn-row">
              <button type="button" disabled={busy} onClick={handlePickAvatar}>
                {t('screen.marketplace.pickAvatar')}
              </button>
              {avatarUrl && (
                <button type="button" disabled={busy} onClick={handleRemoveAvatar}>
                  {t('screen.marketplace.removeAvatar')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="social-field-grid">
        <label className="social-field">
          <span>{t('screen.marketplace.field.name')}</span>
          <input
            type="text"
            name="name"
            dir="auto"
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </label>

        <label className="social-field">
          <span>{t('screen.marketplace.field.handle')}</span>
          <input
            type="text"
            name="handle"
            dir="ltr"
            required
            maxLength={30}
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            disabled={busy}
          />
          <small className="social-field-hint">{t('screen.marketplace.field.handleHint')}</small>
        </label>
      </div>

      <label className="social-field">
        <span>{t('screen.marketplace.field.headline')}</span>
        <input
          type="text"
          name="headline"
          dir="auto"
          maxLength={120}
          placeholder={t('screen.marketplace.field.headlinePlaceholder')}
          value={headline}
          onChange={(e) => setHeadline(e.target.value)}
          disabled={busy}
        />
      </label>

      <label className="social-field">
        <span>{t('screen.marketplace.field.skills')}</span>
        <input
          type="text"
          name="skills"
          dir="auto"
          placeholder={t('screen.marketplace.field.skillsPlaceholder')}
          value={skillsText}
          onChange={(e) => setSkillsText(e.target.value)}
          disabled={busy}
        />
        {skillChips.length > 0 && (
          <ul className="social-chips">
            {skillChips.map((s) => (
              <li key={s} className="social-chip" dir="auto">
                {s}
              </li>
            ))}
          </ul>
        )}
      </label>

      <label className="social-field">
        <span>{t('screen.marketplace.field.bio')}</span>
        <textarea
          name="bio"
          dir="auto"
          rows={3}
          maxLength={1000}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          disabled={busy}
        />
      </label>

      <div className="social-field-grid social-links-grid">
        <label className="social-field">
          <span>{t('screen.marketplace.field.github')}</span>
          <input
            type="url"
            name="github"
            dir="ltr"
            maxLength={300}
            placeholder="https://github.com/..."
            value={github}
            onChange={(e) => setGithub(e.target.value)}
            disabled={busy}
          />
        </label>
        <label className="social-field">
          <span>{t('screen.marketplace.field.linkedin')}</span>
          <input
            type="url"
            name="linkedin"
            dir="ltr"
            maxLength={300}
            placeholder="https://linkedin.com/in/..."
            value={linkedin}
            onChange={(e) => setLinkedin(e.target.value)}
            disabled={busy}
          />
        </label>
        <label className="social-field">
          <span>{t('screen.marketplace.field.website')}</span>
          <input
            type="url"
            name="website"
            dir="ltr"
            maxLength={300}
            placeholder="https://..."
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            disabled={busy}
          />
        </label>
      </div>

      {error && (
        <p className="social-error" role="alert">
          {error}
        </p>
      )}

      <div className="social-form-actions">
        {mode === 'edit' && (
          <div className="social-danger-zone">
            {!confirmDelete ? (
              <button
                type="button"
                className="social-danger-btn"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                {t('screen.marketplace.deleteProfile')}
              </button>
            ) : (
              <div className="social-confirm-box">
                <span>{t('screen.marketplace.deleteProfileConfirm')}</span>
                <div className="social-btn-row">
                  <button
                    type="button"
                    className="social-danger-btn"
                    disabled={busy}
                    onClick={handleDeleteProfile}
                  >
                    {t('screen.marketplace.confirmDelete')}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>
                    {t('screen.marketplace.cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="social-form-submit">
          {mode !== 'onboarding' && (
            <button type="button" disabled={busy} onClick={() => dialogRef.current?.close()}>
              {t('screen.marketplace.cancel')}
            </button>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {mode === 'edit' ? t('screen.marketplace.save') : t('screen.marketplace.create')}
          </button>
        </div>
      </div>
    </form>
  );

  if (mode === 'onboarding') {
    return (
      <section className="social-onboarding">
        <h2>{t('screen.marketplace.onboardingTitle')}</h2>
        <p className="social-muted">{t('screen.marketplace.onboardingDesc')}</p>
        {formBody}
      </section>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      className="social-dialog"
      onClose={() => onClose?.()}
      onClick={(e) => {
        if (e.target === dialogRef.current) dialogRef.current?.close();
      }}
    >
      <div className="social-dialog-inner">
        <div className="social-dialog-head">
          <h2>
            {mode === 'edit'
              ? t('screen.marketplace.editProfileTitle')
              : t('screen.marketplace.createProfileTitle')}
          </h2>
        </div>
        {formBody}
      </div>
    </dialog>
  );
}
