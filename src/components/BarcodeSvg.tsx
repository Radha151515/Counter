import React, { useMemo } from 'react';
import { encodeCode128B } from '../lib/barcode';

interface BarcodeSvgProps {
  value: string;
  height?: number;
  barWidth?: number;
  showLabel?: boolean;
  className?: string;
}

export const BarcodeSvg: React.FC<BarcodeSvgProps> = ({
  value,
  height = 46,
  barWidth = 1.6,
  showLabel = true,
  className = '',
}) => {
  const encoded = useMemo(() => encodeCode128B(value), [value]);
  const svgWidth = Math.ceil(encoded.totalModules * barWidth);
  const labelHeight = showLabel ? 16 : 0;
  const svgHeight = height + labelHeight;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${svgWidth} ${svgHeight}`}
      width="100%"
      height={svgHeight}
      style={{ maxWidth: `${svgWidth}px`, background: '#ffffff' }}
      role="img"
      aria-label={`Barcode ${encoded.text}`}
      className={className}
    >
      <rect x="0" y="0" width={svgWidth} height={svgHeight} fill="#ffffff" />
      {encoded.bars.map((bar, idx) => (
        <rect
          key={idx}
          x={bar.x * barWidth}
          y={2}
          width={bar.width * barWidth}
          height={Math.max(12, height - 4)}
          fill="#0f172a"
        />
      ))}
      {showLabel && (
        <text
          x={svgWidth / 2}
          y={height + 12}
          textAnchor="middle"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
          fontSize="11"
          fontWeight="700"
          fill="#0f172a"
          letterSpacing="0.5"
        >
          {encoded.text}
        </text>
      )}
    </svg>
  );
};
