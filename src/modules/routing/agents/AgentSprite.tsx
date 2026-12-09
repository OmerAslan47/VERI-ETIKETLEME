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

  return (
    <svg
      className={className ? `agent-svg ${className}` : 'agent-svg'}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      width={px}
      height={px}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {layers.staticRuns ? (
        layers.staticRuns.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />)
      ) : (
        <>
          {layers.upperRuns!.map((r, i) => (
            <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
          ))}
          <g className="agent-legs-0">
            {layers.legs0Runs!.map((r, i) => (
              <rect key={i} x={r.x} y={r.y + 14} width={r.w} height={1} fill={r.fill} />
            ))}
          </g>
          <g className="agent-legs-1">
            {layers.legs1Runs!.map((r, i) => (
              <rect key={i} x={r.x} y={r.y + 14} width={r.w} height={1} fill={r.fill} />
            ))}
          </g>
        </>
      )}
    </svg>
  );
});

export default AgentSprite;
