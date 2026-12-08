import { useMemo } from 'react';
import { footprintGeometry } from '../../model/footprint';
import { DEFAULT_PARAMS, type BoxParams } from '../../model/schema';

export function FootprintThumb({ params, size = 44 }: { params?: BoxParams | null; size?: number }) {
  const geo = useMemo(() => footprintGeometry(params ?? DEFAULT_PARAMS, size), [params, size]);
  return (
    <svg className="footprint-thumb" viewBox={`0 0 ${geo.size} ${geo.size}`} width={geo.size} height={geo.size} aria-hidden>
      <rect
        x={geo.rect.x}
        y={geo.rect.y}
        width={geo.rect.width}
        height={geo.rect.height}
        rx={geo.rect.rx}
        className="footprint-rect"
      />
      {geo.lines.map((l, i) => (
        <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} strokeWidth={geo.strokeWidth} className="footprint-line" />
      ))}
    </svg>
  );
}
