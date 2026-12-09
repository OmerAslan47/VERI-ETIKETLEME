import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Lang } from '../../../i18n/index.ts';
import {
  getAgentSnapshot,
  notifyAppError,
  notifyAppSuccess,
  notifyNavigate,
  notifyUserActivity,
  pokeAgent,
  resizeWorld,
  setCurrentModule,
  setDocumentHidden,
  setLayerMounted,
  setReducedMotion,
  subscribeAgents,
} from './agent-store.ts';
import AgentSprite from './AgentSprite.tsx';
import EmoteIcon from './EmoteIcon.tsx';
import { resolveAgentColor } from './settings.ts';
import { AGENT_IDS, SIZE, type AgentId } from './sprites.ts';

interface Props {
  activeModuleId: string;
  lang: Lang;
}

const ERROR_SELECTOR = '.error, [role="alert"]';
const RESULT_SELECTOR = '.result';
const MUTATION_DEBOUNCE_MS = 400;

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

/** Global bottom-floor overlay hosting the roaming pixel agents without blocking user clicks. */
export default function AgentLayer({ activeModuleId, lang }: Props) {
  const { settings, brain } = useSyncExternalStore(subscribeAgents, getAgentSnapshot);
  const [floor, setFloor] = useState(() => ({
    left: typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? 0 : 272,
    width: typeof window !== 'undefined' ? Math.max(200, window.innerWidth - 272) : 600,
  }));

  const agentElsRef = useRef<Map<AgentId, HTMLDivElement>>(new Map());
  const prevModuleRef = useRef<string>(activeModuleId);
  const spriteSizeRef = useRef<number>(SIZE * settings.size);
  spriteSizeRef.current = SIZE * settings.size;

  // Activate scheduler while mounted; pause timers on unmount or hidden document.
  useEffect(() => {
    setLayerMounted(true);
    const onVisibility = () => setDocumentHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setLayerMounted(false);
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

  // Track main.content bounding box (ResizeObserver + resize + RTL dir flips via lang).
  useEffect(() => {
    const measure = () => {
      const main = document.querySelector('main.content');
      const rect = main ? main.getBoundingClientRect() : { left: 0, width: window.innerWidth };
      const left = Math.max(0, Math.round(rect.left));
      const width = Math.max(0, Math.round(rect.width));
      const rtl = document.documentElement.dir === 'rtl';
      setFloor((prev) => (prev.left === left && prev.width === width ? prev : { left, width }));
      resizeWorld(width, rtl);
    };

    measure();
    const main = document.querySelector('main.content');
    const ro = typeof ResizeObserver !== 'undefined' && main ? new ResizeObserver(measure) : null;
    if (ro && main) ro.observe(main);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [lang, settings.size]);

  // React when the user navigates to a labeling module.
  useEffect(() => {
    setCurrentModule(activeModuleId);
    if (prevModuleRef.current !== activeModuleId) {
      prevModuleRef.current = activeModuleId;
      notifyNavigate(activeModuleId);
    }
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

        // Also catch text/elements inserted into an already-mounted .error, [role="alert"] or .result node.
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

  // Click-through pokes (capture passive pointerdown), hover fade (35% opacity), and user activity wake.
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
        const rect = el.getBoundingClientRect();
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          pokeAgent(id);
          break;
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      notifyUserActivity();
      const bandTop = window.innerHeight - spriteSizeRef.current - 28;
      if (e.clientY < bandTop) {
        clearHover();
        return;
      }
      const x = e.clientX;
      const y = e.clientY;
      for (const el of agentElsRef.current.values()) {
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

  const spriteSize = SIZE * settings.size;
  const emoteScale = settings.size >= 4 ? 3 : 2;
  const visibleAgents = AGENT_IDS.filter((id) => settings.agents[id].roam);

  return (
    <div
      className="agent-layer"
      data-scope={settings.scope}
      data-reduced={brain.reducedMotion ? 'true' : 'false'}
      aria-hidden="true"
      style={{
        insetInlineStart: `${floor.left}px`,
        inlineSize: `${floor.width}px`,
        ['--sprite-size' as string]: `${spriteSize}px`,
      }}
    >
      {visibleAgents.map((id) => {
        const a = brain.agents[id];
        const cfg = settings.agents[id];
        const color = resolveAgentColor(id, settings);
        const face = a.blinking && a.mood === 'neutral' ? 'blink' : a.mood;
        const isMoving = a.move !== null && !brain.reducedMotion;
        const isRunning = isMoving && (a.action === 'run' || a.action === 'chase');
        const isInAir = a.action === 'jump' && !brain.reducedMotion;
        const isSitting = a.action === 'sit' && !brain.reducedMotion;
        const renderX = a.move ? a.move.toX : a.x;
        const strideDurMs = Math.round((isRunning ? 200 : 340) / Math.max(0.5, settings.speed));

        const hopClass = isInAir
          ? `agent-hop agent-hop-${a.jumpKind}`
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
            className={isMoving ? 'agent agent-moving' : 'agent'}
            data-agent={id}
            data-action={a.action}
            data-mood={a.mood}
            data-x={Math.round(a.x)}
            data-emote={a.emote ?? ''}
            style={{
              transform: `translateX(${Math.round(renderX)}px)`,
              transition:
                a.move && !brain.reducedMotion
                  ? `transform ${a.move.durationMs}ms linear, opacity 120ms ease`
                  : 'opacity 120ms ease',
              ['--stride-dur' as string]: `${strideDurMs}ms`,
            }}
          >
            {a.emote && (
              <span className={a.bubble ? 'agent-emote agent-emote-bubble' : 'agent-emote'}>
                <EmoteIcon emote={a.emote} scale={emoteScale} />
              </span>
            )}
            <div key={isInAir ? `j-${a.jumpSeq}` : 'g'} className={hopClass}>
              <div className={a.facing === -1 ? 'agent-flip agent-flip-left' : 'agent-flip'}>
                <AgentSprite
                  agent={id}
                  face={face}
                  legs={isInAir ? 2 : 0}
                  stride={isMoving}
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
