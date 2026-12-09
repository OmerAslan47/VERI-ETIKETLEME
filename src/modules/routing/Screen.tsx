import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { fill, moduleKey, type Key } from '../../i18n/index.ts';
import { ModuleHeader, PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import {
  getAgentSnapshot,
  pokeAgent,
  resetAllSettings,
  setPreviewMounted,
  subscribeAgents,
  testAgentMood,
  triggerMeeting,
  updateAgentCustom,
  updateSettings,
} from './agents/agent-store.ts';
import AgentSprite from './agents/AgentSprite.tsx';
import EmoteIcon from './agents/EmoteIcon.tsx';
import {
  COLOR_SWATCHES,
  MAX_NAME_LENGTH,
  MAX_SPEED,
  MIN_SPEED,
  resolveAgentColor,
  type AgentScope,
  type AgentSize,
} from './agents/settings.ts';
import { AGENT_IDS, LOOKS, MOODS, type AgentId, type Mood } from './agents/sprites.ts';
import routingManifest from './index.ts';

const nameKey = (id: AgentId): Key => `screen.routing.name.${id}` as Key;
const moodKey = (mood: Mood): Key => `screen.routing.mood.${mood}` as Key;
const colorKey = (id: (typeof COLOR_SWATCHES)[number]['id']): Key => `screen.routing.color.${id}` as Key;

const SIZE_OPTIONS: readonly { value: AgentSize; labelKey: Key }[] = [
  { value: 1.5, labelKey: 'screen.routing.sizeSmall' },
  { value: 2, labelKey: 'screen.routing.sizeMedium' },
  { value: 3, labelKey: 'screen.routing.sizeLarge' },
];

export default function RoutingScreen({ t, lang }: ScreenProps) {
  const { settings, brain } = useSyncExternalStore(subscribeAgents, getAgentSnapshot);

  useEffect(() => {
    setPreviewMounted(true);
    return () => setPreviewMounted(false);
  }, []);

  const speedFmt = useMemo(
    () => new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    [lang],
  );

  const anyRoaming = AGENT_IDS.some((id) => settings.agents[id].roam);

  return (
    <article className="screen routing-screen">
      <ModuleHeader manifest={routingManifest} t={t} />

      <section className="tool routing-stage-panel" aria-labelledby="routing-stage-heading">
        <div className="routing-stage-head">
          <h2 id="routing-stage-heading">{t('screen.routing.stageTitle')}</h2>
          <p className="hint">{t('screen.routing.stageHint')}</p>
        </div>
        <div className="routing-stage">
          {AGENT_IDS.map((id) => {
            const a = brain.agents[id];
            const cfg = settings.agents[id];
            const defaultName = t(nameKey(id));
            const displayName = cfg.name || defaultName;
            const color = resolveAgentColor(id, settings);
            const isJumping = a.action === 'jump' && !brain.reducedMotion;
            const isSitting = a.action === 'sit' && !brain.reducedMotion;
            const hopClass = isJumping
              ? `agent-hop agent-hop-${a.jumpKind}`
              : isSitting
                ? 'agent-hop agent-sit'
                : 'agent-hop';

            return (
              <button
                key={id}
                type="button"
                className="routing-stage-btn"
                data-stage-agent={id}
                aria-label={fill(t('screen.routing.pokeAgent'), { name: displayName })}
                onClick={() => pokeAgent(id)}
              >
                <span className="routing-stage-figure">
                  <span className="routing-stage-emote" aria-hidden="true">
                    {a.emote && (
                      <span className={a.bubble ? 'agent-emote agent-emote-bubble' : 'agent-emote'}>
                        <EmoteIcon emote={a.emote} scale={3} />
                      </span>
                    )}
                  </span>
                  <span key={isJumping ? `sj-${a.jumpSeq}` : 'sg'} className={hopClass}>
                    <AgentSprite
                      agent={id}
                      face={a.mood}
                      legs={isJumping ? 2 : 0}
                      accessory={cfg.accessory}
                      color={color}
                      scale={5}
                    />
                  </span>
                </span>
                <span className="routing-stage-name">
                  <bdi>{displayName}</bdi>
                </span>
                <span className="routing-stage-mood">{t(moodKey(a.mood))}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="routing-section" aria-labelledby="routing-customize-heading">
        <h2 id="routing-customize-heading">{t('screen.routing.customizeTitle')}</h2>
        <div className="routing-cards">
          {AGENT_IDS.map((id) => {
            const a = brain.agents[id];
            const cfg = settings.agents[id];
            const defaultName = t(nameKey(id));
            const displayName = cfg.name || defaultName;
            const color = resolveAgentColor(id, settings);
            const nameInputId = `routing-name-${id}`;

            return (
              <section key={id} className="tool routing-card" data-agent-card={id}>
                <div className="routing-card-head">
                  <div className="routing-card-preview">
                    {a.emote && (
                      <span className="routing-card-emote" aria-hidden="true">
                        <EmoteIcon emote={a.emote} scale={2} />
                      </span>
                    )}
                    <AgentSprite
                      agent={id}
                      face={a.mood}
                      legs={0}
                      accessory={cfg.accessory}
                      color={color}
                      scale={4}
                    />
                  </div>
                  <div className="routing-card-meta">
                    <h3>
                      <bdi>{displayName}</bdi>
                    </h3>
                    <p className="hint">{t(moduleKey('routing', `slot.${id}`))}</p>
                  </div>
                </div>

                <div className="routing-field">
                  <label htmlFor={nameInputId}>{t('screen.routing.nameLabel')}</label>
                  <input
                    id={nameInputId}
                    type="text"
                    maxLength={MAX_NAME_LENGTH}
                    placeholder={defaultName}
                    value={cfg.name}
                    onChange={(e) => updateAgentCustom(id, { name: e.target.value })}
                  />
                </div>

                <div className="routing-field">
                  <span className="routing-field-label">{t('screen.routing.colorLabel')}</span>
                  <div className="routing-swatches" role="group" aria-label={t('screen.routing.colorLabel')}>
                    <button
                      type="button"
                      className="routing-swatch routing-swatch-default"
                      aria-label={t('screen.routing.colorDefault')}
                      aria-pressed={cfg.color === ''}
                      onClick={() => updateAgentCustom(id, { color: '' })}
                    >
                      <span className="routing-swatch-dot" style={{ backgroundColor: LOOKS[id].color }} aria-hidden="true" />
                      <span>{t('screen.routing.colorDefault')}</span>
                    </button>
                    {COLOR_SWATCHES.map((sw) => (
                      <button
                        key={sw.id}
                        type="button"
                        className="routing-swatch"
                        aria-label={t(colorKey(sw.id))}
                        aria-pressed={cfg.color === sw.hex}
                        style={{ backgroundColor: sw.hex }}
                        onClick={() => updateAgentCustom(id, { color: sw.hex })}
                      />
                    ))}
                  </div>
                </div>

                <div className="routing-toggles">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={cfg.accessory}
                      onChange={(e) => updateAgentCustom(id, { accessory: e.target.checked })}
                    />
                    <span>{t('screen.routing.accessory')}</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={cfg.roam}
                      onChange={(e) => updateAgentCustom(id, { roam: e.target.checked })}
                    />
                    <span>{t('screen.routing.roam')}</span>
                  </label>
                </div>

                <div className="routing-field">
                  <span className="routing-field-label">{t('screen.routing.testMood')}</span>
                  <div className="routing-moods">
                    {MOODS.map((mood) => (
                      <button
                        key={mood}
                        type="button"
                        className="routing-mood-btn"
                        aria-pressed={a.mood === mood}
                        onClick={() => testAgentMood(id, mood, 6_000)}
                      >
                        {t(moodKey(mood))}
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </section>

      <section className="tool routing-settings" aria-labelledby="routing-settings-heading">
        <h2 id="routing-settings-heading">{t('screen.routing.settingsTitle')}</h2>

        <div className="routing-settings-list">
          <label className="check">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => updateSettings((prev) => ({ ...prev, enabled: e.target.checked }))}
            />
            <span>{t('screen.routing.enabled')}</span>
          </label>

          <fieldset className="routing-radio-group">
            <legend>{t('screen.routing.scopeLabel')}</legend>
            <div className="routing-radio-row">
              {(['everywhere', 'agents-page'] as readonly AgentScope[]).map((scope) => (
                <label key={scope} className="check">
                  <input
                    type="radio"
                    name="routing-scope"
                    value={scope}
                    checked={settings.scope === scope}
                    onChange={() => updateSettings((prev) => ({ ...prev, scope }))}
                  />
                  <span>
                    {t(scope === 'everywhere' ? 'screen.routing.scopeEverywhere' : 'screen.routing.scopeAgentsPage')}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="routing-radio-group">
            <legend>{t('screen.routing.sizeLabel')}</legend>
            <div className="routing-radio-row">
              {SIZE_OPTIONS.map((opt) => (
                <label key={opt.value} className="check">
                  <input
                    type="radio"
                    name="routing-size"
                    value={opt.value}
                    checked={settings.size === opt.value}
                    onChange={() => updateSettings((prev) => ({ ...prev, size: opt.value }))}
                  />
                  <span>{t(opt.labelKey)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="routing-speed-row">
            <label htmlFor="routing-speed">{t('screen.routing.speedLabel')}</label>
            <input
              id="routing-speed"
              type="range"
              min={MIN_SPEED}
              max={MAX_SPEED}
              step={0.1}
              value={settings.speed}
              onChange={(e) => updateSettings((prev) => ({ ...prev, speed: Number(e.target.value) }))}
            />
            <span className="routing-speed-val">{`${speedFmt.format(settings.speed)}×`}</span>
          </div>

          <div className="routing-meet-row">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.meetings}
                onChange={(e) => updateSettings((prev) => ({ ...prev, meetings: e.target.checked }))}
              />
              <span>{t('screen.routing.meetings')}</span>
            </label>
            <button
              type="button"
              disabled={!settings.enabled || !anyRoaming}
              onClick={() => triggerMeeting()}
            >
              {t('screen.routing.meetNow')}
            </button>
          </div>

          <label className="check">
            <input
              type="checkbox"
              checked={settings.reactions}
              onChange={(e) => updateSettings((prev) => ({ ...prev, reactions: e.target.checked }))}
            />
            <span>{t('screen.routing.reactions')}</span>
          </label>

          <div className="actions">
            <button type="button" onClick={() => resetAllSettings()}>
              {t('screen.routing.resetDefaults')}
            </button>
          </div>
        </div>
      </section>

      <section className="routing-planned">
        <p className="hint">{t('screen.routing.suggestionsStubNote')}</p>
        <PlannedSlots manifest={routingManifest} t={t} />
      </section>
    </article>
  );
}
