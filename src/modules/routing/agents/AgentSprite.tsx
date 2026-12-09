import { memo, useMemo } from 'react';
import { colorForBody, composeGrid, runs, type FaceKey, type LegFrame } from './pixel.ts';
import { LOOKS, SIZE, type AgentId } from './sprites.ts';

export interface AgentSpriteProps {
  agent: AgentId;
  face: FaceKey;
  legs?: LegFrame;
  /** When true, renders leg frames 0 and 1 in toggleable groups for CSS steps() walking/running. */
  stride?: boolean;
  accessory?: boolean;
  color?: string;
  scale?: number;
  className?: string;
}

const AgentSprite = memo(function AgentSprite({
  agent,
  face,
  legs = 0,
  stride = false,
  accessory = true,
  color,
  scale = 1.5,
  className,
}: AgentSpriteProps) {
  const bodyColor = color || LOOKS[agent].color;

  const layers = useMemo(() => {
    const resolve = colorForBody(bodyColor);
    if (!stride) {
      return {
        staticRuns: runs(composeGrid(agent, face, legs, accessory), resolve),
        upperRuns: null,
        legs0Runs: null,
        legs1Runs: null,
      };
    }
    const grid0 = composeGrid(agent, face, 0, accessory);
    const grid1 = composeGrid(agent, face, 1, accessory);
    return {
      staticRuns: null,
      upperRuns: runs(grid0.slice(0, 14), resolve),
      legs0Runs: runs(grid0.slice(14), resolve),
      legs1Runs: runs(grid1.slice(14), resolve),
    };
  }, [agent, face, legs, stride, accessory, bodyColor]);

  const px = Math.round(SIZE * scale);

  const svgProps = { viewBox: `0 0 ${SIZE} ${SIZE}`, width: px, height: px, shapeRendering: 'crispEdges', 'aria-hidden': true } as const;
  const rects = (list: { x: number; y: number; w: number; fill: string }[], dy = 0) =>
    list.map((r, i) => <rect key={i} x={r.x} y={r.y + dy} width={r.w} height={1} fill={r.fill} />);

  if (layers.staticRuns) {
    return (
      <svg className={className ? `agent-svg ${className}` : 'agent-svg'} {...svgProps}>
        {rects(layers.staticRuns)}
      </svg>
    );
  }
  // Walking: the two leg frames are separate <svg> elements stacked over the body, so the CSS steps() opacity swap
  // runs on promoted layers in the compositor. Inside one <svg> (as <g> groups) every swap was a main-thread repaint:
  // measured 7-9 % main-thread time with five agents walking, ~1000 style recalcs in 15 s.
  return (
    <span className={className ? `agent-sprite-stack ${className}` : 'agent-sprite-stack'} style={{ inlineSize: px, blockSize: px }}>
      <svg className="agent-svg" {...svgProps}>
        {rects(layers.upperRuns!)}
      </svg>
      <svg className="agent-legs-svg agent-legs-0" {...svgProps}>
        {rects(layers.legs0Runs!, 14)}
      </svg>
      <svg className="agent-legs-svg agent-legs-1" {...svgProps}>
        {rects(layers.legs1Runs!, 14)}
      </svg>
    </span>
  );
});

export default AgentSprite;
