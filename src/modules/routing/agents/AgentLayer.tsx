import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Lang } from '../../../i18n/index.ts';
import {
  getAgentSnapshot,
  notifyAppError,
  notifyAppSuccess,
  notifyNavigate,
  notifyUserActivity,
  pokeAgent,
  refreshSurfaces,
  setCurrentModule,
  setDocumentHidden,
  setLayerMounted,
  setReducedMotion,
  setSurfaceCollector,
  subscribeAgents,
  type SurfaceSnapshot,
} from './agent-store.ts';
import AgentSprite from './AgentSprite.tsx';
import { agentFromHash, isAgentId, surfaceTag, type MoveEasing } from './brain.ts';
import EmoteIcon from './EmoteIcon.tsx';
import { resolveAgentColor } from './settings.ts';
import { AGENT_IDS, SIZE, type AgentId } from './sprites.ts';
import { buildSurfaces, firstLineRect, SURFACE_SELECTOR, textLineTop, type RawSurfaceCandidate } from './surfaces.ts';

interface Props {
  activeModuleId: string;
  lang: Lang;
}

const ERROR_SELECTOR = '.error, [role="alert"]';
const RESULT_SELECTOR = '.result';
const MUTATION_DEBOUNCE_MS = 400;
const SCROLL_THROTTLE_MS = 200;

// Stable per-element surface keys across scrolls/resizes without mutating DOM attributes.
const elementKeys = new WeakMap<Element, string>();
let nextElementKeyId = 1;
let sharedRange: Range | null = null;

function stableKeyFor(el: Element, prefix: string): string {
  let key = elementKeys.get(el);
  if (!key) {
    key = `${prefix}:${nextElementKeyId++}`;
    elementKeys.set(el, key);
  }
  return key;
}

function isTextElement(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'P' || tag === 'LABEL') return true;
  if (tag === 'A' && Boolean(el.closest('nav'))) return true;
  if (tag === 'BUTTON' && el.classList.contains('primary')) return true;
  return false;
}

function collectDomSurfaces(activeModuleId: string, spriteSize: number): SurfaceSnapshot {
  const t0 = performance.now();
  const viewWidth = window.innerWidth;
  const viewHeight = window.innerHeight;
  const rtl = document.documentElement.dir === 'rtl';
  const activeOwner = isAgentId(activeModuleId) ? activeModuleId : null;
  const nodes = document.querySelectorAll(SURFACE_SELECTOR);
  const candidates: RawSurfaceCandidate[] = [];
  const minW = spriteSize;

  if (!sharedRange) sharedRange = document.createRange();

  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.closest('dialog, .agent-layer')) continue;

    const box = el.getBoundingClientRect();
    if (box.height <= 0 || box.width < minW) continue;
    if (box.bottom < spriteSize || box.top > viewHeight - 2) continue;
    if (box.right <= 0 || box.left >= viewWidth) continue;

    const tag = el.tagName;
    let left: number;
    let right: number;
    let top: number;
    let height: number;

    if (isTextElement(el)) {
      const target =
        tag === 'LABEL' && el.querySelector('input, select, textarea') ? (el.querySelector('span') ?? el) : el;
      sharedRange.selectNodeContents(target);
      const line = firstLineRect(sharedRange.getClientRects());
      if (!line) continue;
      if (line.right - line.left < minW || line.right <= 0 || line.left >= viewWidth) continue;
      if (line.top > viewHeight - 2) continue;

      const fontSize = parseFloat(getComputedStyle(target).fontSize) || 15;
      top = textLineTop(line.top, fontSize);
      if (top < spriteSize || top > viewHeight - 2) continue;
      left = line.left;
      right = line.right;
      height = line.height;
    } else {
      if (box.top < spriteSize) continue;
      left = box.left;
      right = box.right;
      top = box.top;
      height = box.height;
    }

    let owner: AgentId | null = null;
    let key: string;
    if (tag === 'A' && el.closest('nav')) {
      owner = agentFromHash(el.getAttribute('href') ?? '');
      key = owner ? `nav:${owner}` : stableKeyFor(el, 'el');
    } else if (tag === 'H1' && el.closest('main.content')) {
      owner = activeOwner;
      key = owner ? `title:${owner}` : stableKeyFor(el, 'h1');
    } else {
      key = stableKeyFor(el, 'el');
    }

    candidates.push({ key, left, right, top, height, owner });
  }

  const surfaces = buildSurfaces(candidates, viewWidth, viewHeight, spriteSize);
  const durationMs = performance.now() - t0;
  if (import.meta.env.DEV && durationMs > 2) {
    console.warn(`[agents] surface collection took ${durationMs.toFixed(2)} ms (> 2 ms)`);
  }
  return { surfaces, viewWidth, viewHeight, rtl, durationMs };
}

function hasNonEmptyText(el: Element): boolean {
  return (el.textContent ?? '').trim().length > 0;
}

function insideLayer(node: Node | null): boolean {
  if (!node) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(el?.closest('.agent-layer'));
}

function scanAddedNode(node: Node): 'error' | 'result' | null {
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  if (el.closest('.agent-layer')) return null;

  if (el.matches(ERROR_SELECTOR) && hasNonEmptyText(el)) return 'error';
  const nestedError = el.querySelector(ERROR_SELECTOR);
  if (nestedError && !nestedError.closest('.agent-layer') && hasNonEmptyText(nestedError)) return 'error';

  if (el.matches(RESULT_SELECTOR) && hasNonEmptyText(el)) return 'result';
  const nestedResult = el.querySelector(RESULT_SELECTOR);
  if (nestedResult && !nestedResult.closest('.agent-layer') && hasNonEmptyText(nestedResult)) return 'result';

  return null;
}

function cssEasing(easing: MoveEasing): string {
  if (easing === 'fall') return 'cubic-bezier(0.55, 0.05, 0.9, 0.35)';
  if (easing === 'hop') return 'cubic-bezier(0.25, 0.1, 0.25, 1)';
  return 'linear';
}

/** Global full-window overlay hosting the 2-D roaming pixel agents without blocking user clicks. */
export default function AgentLayer({ activeModuleId, lang }: Props) {
  const { settings, brain } = useSyncExternalStore(subscribeAgents, getAgentSnapshot);

  const agentElsRef = useRef<Map<AgentId, HTMLDivElement>>(new Map());
  const prevModuleRef = useRef<string>(activeModuleId);
  const activeModuleRef = useRef<string>(activeModuleId);
  activeModuleRef.current = activeModuleId;
  const spriteSizeRef = useRef<number>(Math.round(SIZE * settings.size));
  spriteSizeRef.current = Math.round(SIZE * settings.size);

  // Register DOM surface collector and activate scheduler while mounted; pause timers on hidden document.
  useEffect(() => {
    setSurfaceCollector(() => collectDomSurfaces(activeModuleRef.current, spriteSizeRef.current));
    refreshSurfaces();
    setLayerMounted(true);

    const onVisibility = () => setDocumentHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setLayerMounted(false);
      setSurfaceCollector(null);
    };
  }, []);

  // Follow prefers-reduced-motion changes dynamically.
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Refresh perches on resize, hashchange, RTL/lang/size changes, and capture scroll (throttled to 200 ms).
  useEffect(() => {
    refreshSurfaces();

    let lastScroll = 0;
    let scrollTimer: number | null = null;
    const onScroll = () => {
      const now = performance.now();
      const elapsed = now - lastScroll;
      if (elapsed >= SCROLL_THROTTLE_MS) {
        lastScroll = now;
        if (scrollTimer !== null) {
          clearTimeout(scrollTimer);
          scrollTimer = null;
        }
        refreshSurfaces();
      } else if (scrollTimer === null) {
        scrollTimer = window.setTimeout(() => {
          scrollTimer = null;
          lastScroll = performance.now();
          refreshSurfaces();
        }, SCROLL_THROTTLE_MS - elapsed);
      }
    };

    const onResize = () => refreshSurfaces();
    const onHashChange = () => refreshSurfaces();

    const main = document.querySelector('main.content');
    const ro = typeof ResizeObserver !== 'undefined' && main ? new ResizeObserver(onResize) : null;
    if (ro && main) ro.observe(main);

    window.addEventListener('resize', onResize);
    window.addEventListener('hashchange', onHashChange);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('hashchange', onHashChange);
      document.removeEventListener('scroll', onScroll, { capture: true });
      if (scrollTimer !== null) clearTimeout(scrollTimer);
    };
  }, [lang, settings.size]);

  // React when navigating to a labeling module; allow lazy screen a brief tick to mount its h1 title.
  useEffect(() => {
    setCurrentModule(activeModuleId);
    let navTimer: number | null = null;
    if (prevModuleRef.current !== activeModuleId) {
      prevModuleRef.current = activeModuleId;
      refreshSurfaces();
      navTimer = window.setTimeout(() => {
        navTimer = null;
        refreshSurfaces();
        notifyNavigate(activeModuleId);
      }, 60);
    }
    return () => {
      if (navTimer !== null) clearTimeout(navTimer);
    };
  }, [activeModuleId]);

  // Observe errors (.error, [role="alert"], window errors) and successes (.result) outside the layer.
  useEffect(() => {
    let pending: 'error' | 'result' | null = null;
    let timer: number | null = null;

    const queue = (kind: 'error' | 'result') => {
      if (kind === 'error' || pending === null) pending = kind;
      if (timer !== null) clearTimeout(timer);
      timer = window.setTimeout(() => {
        const fire = pending;
        pending = null;
        timer = null;
        if (fire === 'error') notifyAppError();
        else if (fire === 'result') notifyAppSuccess();
      }, MUTATION_DEBOUNCE_MS);
    };

    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
        if (insideLayer(m.target)) continue;

        let found: 'error' | 'result' | null = null;
        for (const node of m.addedNodes) {
          const hit = scanAddedNode(node);
          if (hit === 'error') {
            found = 'error';
            break;
          }
          if (hit === 'result') found = 'result';
        }

        if (!found && m.target.nodeType === Node.ELEMENT_NODE) {
          const targetEl = m.target as Element;
          const errAncestor = targetEl.closest(ERROR_SELECTOR);
          if (errAncestor && !errAncestor.closest('.agent-layer') && hasNonEmptyText(errAncestor)) {
            found = 'error';
          } else {
            const resAncestor = targetEl.closest(RESULT_SELECTOR);
            if (resAncestor && !resAncestor.closest('.agent-layer') && hasNonEmptyText(resAncestor)) {
              found = 'result';
            }
          }
        }

        if (found) queue(found);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    const onWinError = () => queue('error');
    const onRejection = () => queue('error');
    window.addEventListener('error', onWinError);
    window.addEventListener('unhandledrejection', onRejection);

    return () => {
      mo.disconnect();
      window.removeEventListener('error', onWinError);
      window.removeEventListener('unhandledrejection', onRejection);
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  // Whole-window click-through pokes (capture passive pointerdown), hover fade (35% opacity), and activity wake.
  useEffect(() => {
    const clearHover = () => {
      for (const el of agentElsRef.current.values()) {
        el.classList.remove('agent-hovered');
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      notifyUserActivity();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const x = e.clientX;
      const y = e.clientY;
      for (const [id, el] of agentElsRef.current) {
        if (el.dataset.surface === 'away') continue;
        const rect = el.getBoundingClientRect();
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          pokeAgent(id);
          break;
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      notifyUserActivity();
      const x = e.clientX;
      const y = e.clientY;
      for (const el of agentElsRef.current.values()) {
        if (el.dataset.surface === 'away') {
          el.classList.remove('agent-hovered');
          continue;
        }
        const rect = el.getBoundingClientRect();
        const over = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        el.classList.toggle('agent-hovered', over);
      }
    };

    const onActivity = () => notifyUserActivity();

    document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('keydown', onActivity, { passive: true });
    document.addEventListener('wheel', onActivity, { passive: true });
    document.documentElement.addEventListener('pointerleave', clearHover, { passive: true });
    window.addEventListener('blur', clearHover);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, { capture: true });
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('keydown', onActivity);
      document.removeEventListener('wheel', onActivity);
      document.documentElement.removeEventListener('pointerleave', clearHover);
      window.removeEventListener('blur', clearHover);
      clearHover();
    };
  }, []);

  const spriteSize = Math.round(SIZE * settings.size);
  const emoteScale = settings.size >= 3 ? 3 : 2;
  const visibleAgents = AGENT_IDS.filter((id) => settings.agents[id].roam);

  return (
    <div
      className="agent-layer"
      data-scope={settings.scope}
      data-reduced={brain.reducedMotion ? 'true' : 'false'}
      aria-hidden="true"
      style={{ ['--sprite-size' as string]: `${spriteSize}px` }}
    >
      {visibleAgents.map((id) => {
        const a = brain.agents[id];
        const cfg = settings.agents[id];
        const color = resolveAgentColor(id, settings);
        const face = a.blinking && a.mood === 'neutral' ? 'blink' : a.mood;
        const surf = surfaceTag(brain, a);
        const isAirborne =
          !brain.reducedMotion &&
          (a.action === 'jump' ||
            a.action === 'hop' ||
            a.action === 'fall' ||
            (a.action === 'meeting' && a.move?.easing === 'hop'));
        const isLeaping =
          !brain.reducedMotion && (a.action === 'hop' || (a.action === 'meeting' && a.move?.easing === 'hop'));
        const isWalking = a.move !== null && !brain.reducedMotion && !isAirborne;
        const isRunning = isWalking && (a.action === 'run' || a.action === 'chase' || a.action === 'exit');
        const isSitting = a.action === 'sit' && !brain.reducedMotion;
        const renderX = a.move ? a.move.toX : a.x;
        const renderY = a.move ? a.move.toY : a.y;
        const strideDurMs = Math.round((isRunning ? 200 : 340) / Math.max(0.5, settings.speed));

        const hopClass =
          a.action === 'jump' && !brain.reducedMotion
            ? `agent-hop agent-hop-${a.jumpKind}`
            : isLeaping
              ? 'agent-hop agent-hop-leap'
              : isSitting
                ? 'agent-hop agent-sit'
                : 'agent-hop';

        return (
          <div
            key={id}
            ref={(el) => {
              if (el) agentElsRef.current.set(id, el);
              else agentElsRef.current.delete(id);
            }}
            className={isWalking ? 'agent agent-moving' : 'agent'}
            data-agent={id}
            data-action={a.action}
            data-mood={a.mood}
            data-x={Math.round(a.x)}
            data-y={Math.round(a.y)}
            data-surface={surf}
            data-emote={a.emote ?? ''}
            style={{
              transform: `translate(${Math.round(renderX)}px, ${Math.round(renderY)}px)`,
              transition:
                a.move && !brain.reducedMotion
                  ? `transform ${a.move.durationMs}ms ${cssEasing(a.move.easing)}, opacity 120ms ease`
                  : 'opacity 120ms ease',
              ['--stride-dur' as string]: `${strideDurMs}ms`,
              ['--hop-dur' as string]: `${a.move ? a.move.durationMs : 500}ms`,
            }}
          >
            {a.emote && surf !== 'away' && (
              <span className={a.bubble ? 'agent-emote agent-emote-bubble' : 'agent-emote'}>
                <EmoteIcon emote={a.emote} scale={emoteScale} />
              </span>
            )}
            <div key={isAirborne && a.action !== 'fall' ? `j-${a.jumpSeq}` : 'g'} className={hopClass}>
              <div className={a.facing === -1 ? 'agent-flip agent-flip-left' : 'agent-flip'}>
                <AgentSprite
                  agent={id}
                  face={face}
                  legs={isAirborne ? 2 : 0}
                  stride={isWalking}
                  accessory={cfg.accessory}
                  color={color}
                  scale={settings.size}
                />
              </div>
            </div>
            {isRunning && (
              <span
                className={a.facing === -1 ? 'agent-dust agent-dust-right' : 'agent-dust agent-dust-left'}
                aria-hidden="true"
              >
                <span className="agent-dust-p1" />
                <span className="agent-dust-p2" />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
