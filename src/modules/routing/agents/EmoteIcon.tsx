import { memo, useMemo } from 'react';
import { emoteColor, runs } from './pixel.ts';
import { EMOTES, type Emote } from './sprites.ts';

export interface EmoteIconProps {
  emote: Emote;
  scale?: number;
  className?: string;
}

const EmoteIcon = memo(function EmoteIcon({ emote, scale = 2, className }: EmoteIconProps) {
  const { width, height, rects } = useMemo(() => {
    const grid = EMOTES[emote];
    return {
      width: grid[0].length,
      height: grid.length,
      rects: runs(grid, emoteColor),
    };
  }, [emote]);

  return (
    <svg
      className={className ? `agent-emote-svg ${className}` : 'agent-emote-svg'}
      viewBox={`0 0 ${width} ${height}`}
      width={width * scale}
      height={height * scale}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
      ))}
    </svg>
  );
});

export default EmoteIcon;
