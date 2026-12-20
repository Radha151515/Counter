import React, { useRef, useState } from 'react';
import { NormalizedCropRect, PerspectiveQuad, PVC_ASPECT_RATIO } from '../lib/aadhaarPvcEngine';
import { clamp01 } from '../lib/pvcImageProcessing';

export type CropStageMode = 'RECT' | 'QUAD';

interface VisualCropStageProps {
  imageUrl: string;
  surfaceWidth: number;
  surfaceHeight: number;
  crop: NormalizedCropRect;
  onChange: (next: NormalizedCropRect) => void;
  quad?: PerspectiveQuad | null;
  onQuadChange?: (next: PerspectiveQuad) => void;
  cropMode?: CropStageMode;
  zoom?: number; // 0.5 .. 3.0 (1 = fit)
  lockPvcRatio: boolean;
  targetAspectRatio?: number;
  sideLabel: string;
  accentColor: 'royalblue' | 'saffron';
  lowConfidenceWarning?: boolean;
}

type RectDragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';
type QuadCornerKey = 'tl' | 'tr' | 'br' | 'bl';

const MIN_SIZE = 0.08;

export const VisualCropStage: React.FC<VisualCropStageProps> = ({
  imageUrl,
  surfaceWidth,
  surfaceHeight,
  crop,
  onChange,
  quad,
  onQuadChange,
  cropMode = 'RECT',
  zoom = 1,
  lockPvcRatio,
  targetAspectRatio = PVC_ASPECT_RATIO,
  sideLabel,
  accentColor,
  lowConfidenceWarning = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rectDrag, setRectDrag] = useState<{
    handle: RectDragHandle;
    startClientX: number;
    startClientY: number;
    startCrop: NormalizedCropRect;
    stageW: number;
    stageH: number;
  } | null>(null);

  const [quadDrag, setQuadDrag] = useState<{
    corner: QuadCornerKey;
    startClientX: number;
    startClientY: number;
    startQuad: PerspectiveQuad;
    stageW: number;
    stageH: number;
  } | null>(null);

  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);
  const safeZoom = Math.max(0.5, Math.min(3.0, zoom));

  const activeQuad: PerspectiveQuad = quad || {
    tl: { x: crop.x, y: crop.y },
    tr: { x: crop.x + crop.width, y: crop.y },
    br: { x: crop.x + crop.width, y: crop.y + crop.height },
    bl: { x: crop.x, y: crop.y + crop.height },
  };

  const clampRect = (rect: NormalizedCropRect): NormalizedCropRect => {
    const w = Math.max(MIN_SIZE, Math.min(1, rect.width));
    const h = Math.max(MIN_SIZE, Math.min(1, rect.height));
    const x = Math.max(0, Math.min(1 - w, rect.x));
    const y = Math.max(0, Math.min(1 - h, rect.y));
    return { x, y, width: w, height: h };
  };

  const handleRectPointerDown = (e: React.PointerEvent, handle: RectDragHandle) => {
    e.preventDefault();
    e.stopPropagation();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setRectDrag({
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
      stageW: box.width,
      stageH: box.height,
    });
  };

  const handleQuadPointerDown = (e: React.PointerEvent, corner: QuadCornerKey) => {
    e.preventDefault();
    e.stopPropagation();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setQuadDrag({
      corner,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startQuad: {
        tl: { ...activeQuad.tl },
        tr: { ...activeQuad.tr },
        br: { ...activeQuad.br },
        bl: { ...activeQuad.bl },
      },
      stageW: box.width,
      stageH: box.height,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (quadDrag && onQuadChange) {
      e.preventDefault();
      const dx = (e.clientX - quadDrag.startClientX) / quadDrag.stageW;
      const dy = (e.clientY - quadDrag.startClientY) / quadDrag.stageH;
      const s = quadDrag.startQuad;
      const next: PerspectiveQuad = {
        tl: { ...s.tl },
        tr: { ...s.tr },
        br: { ...s.br },
        bl: { ...s.bl },
      };
      next[quadDrag.corner] = {
        x: clamp01(s[quadDrag.corner].x + dx),
        y: clamp01(s[quadDrag.corner].y + dy),
      };
      onQuadChange(next);
      return;
    }

    if (!rectDrag) return;
    e.preventDefault();
    const dx = (e.clientX - rectDrag.startClientX) / rectDrag.stageW;
    const dy = (e.clientY - rectDrag.startClientY) / rectDrag.stageH;
    const s = rectDrag.startCrop;

    if (rectDrag.handle === 'move') {
      onChange(
        clampRect({
          x: s.x + dx,
          y: s.y + dy,
          width: s.width,
          height: s.height,
        }),
      );
      return;
    }

    let left = s.x;
    let right = s.x + s.width;
    let top = s.y;
    let bottom = s.y + s.height;

    const h = rectDrag.handle;
    if (h.includes('w')) left = Math.max(0, Math.min(right - MIN_SIZE, s.x + dx));
    if (h.includes('e')) right = Math.min(1, Math.max(left + MIN_SIZE, s.x + s.width + dx));
    if (h.includes('n')) top = Math.max(0, Math.min(bottom - MIN_SIZE, s.y + dy));
    if (h.includes('s')) bottom = Math.min(1, Math.max(top + MIN_SIZE, s.y + s.height + dy));

    let nextW = right - left;
    let nextH = bottom - top;

    if (lockPvcRatio) {
      const driveByHeight = h === 'n' || h === 's';
      if (driveByHeight) {
        nextW = (nextH * targetAspectRatio) / surfaceRatio;
        if (left + nextW > 1) {
          nextW = 1 - left;
          nextH = (nextW * surfaceRatio) / targetAspectRatio;
        }
      } else {
        nextH = (nextW * surfaceRatio) / targetAspectRatio;
        if (h.includes('n')) {
          top = bottom - nextH;
          if (top < 0) {
            top = 0;
            nextH = bottom;
            nextW = (nextH * targetAspectRatio) / surfaceRatio;
            if (h.includes('w')) left = right - nextW;
          }
        } else if (top + nextH > 1) {
          nextH = 1 - top;
          nextW = (nextH * targetAspectRatio) / surfaceRatio;
          if (h.includes('w')) left = right - nextW;
        }
      }
      if (h.includes('w')) {
        left = Math.max(0, right - nextW);
      }
    }

    onChange(clampRect({ x: left, y: top, width: nextW, height: nextH }));
  };

  const handlePointerUp = () => {
    setRectDrag(null);
    setQuadDrag(null);
  };

  const borderClass = lowConfidenceWarning
    ? 'border-amber-500'
    : accentColor === 'royalblue'
      ? 'border-royalblue'
      : 'border-saffron';
  const strokeColor = lowConfidenceWarning ? '#D97706' : accentColor === 'royalblue' ? '#1E3A8A' : '#FF6B00';
  const handleBg = lowConfidenceWarning
    ? 'bg-amber-600'
    : accentColor === 'royalblue'
      ? 'bg-royalblue'
      : 'bg-saffron';

  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });

  const quadSvgPts = `${activeQuad.tl.x * 100},${activeQuad.tl.y * 100} ${activeQuad.tr.x * 100},${activeQuad.tr.y * 100} ${activeQuad.br.x * 100},${activeQuad.br.y * 100} ${activeQuad.bl.x * 100},${activeQuad.bl.y * 100}`;
  const isZoomed = Math.abs(safeZoom - 1) > 0.02;

  return (
    <div
      className={`bg-slate-100 border rounded-xl p-3 flex select-none overflow-auto ${
        lowConfidenceWarning ? 'border-amber-400 ring-2 ring-amber-200/70' : 'border-slate-200'
      }`}
      style={{ maxHeight: '66vh', justifyContent: isZoomed ? 'flex-start' : 'center' }}
    >
      <div
        ref={containerRef}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative inline-block touch-none shrink-0"
        style={{
          width: isZoomed ? `${Math.round(safeZoom * 100)}%` : undefined,
          maxWidth: isZoomed ? 'none' : '100%',
        }}
      >
        <img
          src={imageUrl}
          alt={`Document preview for ${sideLabel}`}
          draggable={false}
          className={`block rounded border border-slate-300 bg-white ${
            isZoomed ? 'w-full h-auto' : 'max-w-full max-h-[60vh] w-auto h-auto'
          }`}
        />

        {cropMode === 'QUAD' ? (
          <>
            {/* SVG dimmed outer mask & 4-corner perspective polygon */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
            >
              <path
                fill="rgba(15, 23, 42, 0.45)"
                fillRule="evenodd"
                d={`M0,0 H100 V100 H0 Z M${activeQuad.tl.x * 100},${activeQuad.tl.y * 100} L${activeQuad.tr.x * 100},${activeQuad.tr.y * 100} L${activeQuad.br.x * 100},${activeQuad.br.y * 100} L${activeQuad.bl.x * 100},${activeQuad.bl.y * 100} Z`}
              />
              <polygon
                points={quadSvgPts}
                fill="none"
                stroke={strokeColor}
                strokeWidth="0.45"
              />
              {/* Perspective rule-of-thirds grid */}
              {[1 / 3, 2 / 3].map((t) => {
                const top = lerp(activeQuad.tl, activeQuad.tr, t);
                const bot = lerp(activeQuad.bl, activeQuad.br, t);
                const left = lerp(activeQuad.tl, activeQuad.bl, t);
                const right = lerp(activeQuad.tr, activeQuad.br, t);
                return (
                  <g key={t} stroke="rgba(255,255,255,0.55)" strokeWidth="0.22">
                    <line x1={top.x * 100} y1={top.y * 100} x2={bot.x * 100} y2={bot.y * 100} />
                    <line x1={left.x * 100} y1={left.y * 100} x2={right.x * 100} y2={right.y * 100} />
                  </g>
                );
              })}
            </svg>

            <div
              className={`absolute px-1.5 py-0.5 text-[10px] font-bold text-white rounded-xs pointer-events-none ${handleBg}`}
              style={{
                left: `${Math.min(82, activeQuad.tl.x * 100 + 1)}%`,
                top: `${Math.min(90, activeQuad.tl.y * 100 + 1)}%`,
              }}
            >
              {sideLabel} · 4-CORNER
            </div>

            {(['tl', 'tr', 'br', 'bl'] as QuadCornerKey[]).map((corner) => (
              <button
                key={corner}
                type="button"
                aria-label={`Drag perspective corner ${corner.toUpperCase()}`}
                onPointerDown={(e) => handleQuadPointerDown(e, corner)}
                className={`absolute w-5 h-5 -ml-2.5 -mt-2.5 rounded-full border-2 border-white shadow-md flex items-center justify-center text-[8px] font-bold text-white cursor-grab active:cursor-grabbing ${handleBg}`}
                style={{
                  left: `${activeQuad[corner].x * 100}%`,
                  top: `${activeQuad[corner].y * 100}%`,
                }}
              >
                {corner.toUpperCase()}
              </button>
            ))}
          </>
        ) : (
          <>
            {/* Dimmed outside mask */}
            <div
              className="absolute inset-x-0 top-0 bg-slate-950/45 pointer-events-none"
              style={{ height: `${crop.y * 100}%` }}
            />
            <div
              className="absolute inset-x-0 bottom-0 bg-slate-950/45 pointer-events-none"
              style={{ height: `${Math.max(0, (1 - crop.y - crop.height) * 100)}%` }}
            />
            <div
              className="absolute left-0 bg-slate-950/45 pointer-events-none"
              style={{
                top: `${crop.y * 100}%`,
                height: `${crop.height * 100}%`,
                width: `${crop.x * 100}%`,
              }}
            />
            <div
              className="absolute right-0 bg-slate-950/45 pointer-events-none"
              style={{
                top: `${crop.y * 100}%`,
                height: `${crop.height * 100}%`,
                width: `${Math.max(0, (1 - crop.x - crop.width) * 100)}%`,
              }}
            />

            {/* Interactive Crop Rectangle */}
            <div
              onPointerDown={(e) => handleRectPointerDown(e, 'move')}
              className={`absolute border-2 ${borderClass} cursor-move`}
              style={{
                left: `${crop.x * 100}%`,
                top: `${crop.y * 100}%`,
                width: `${crop.width * 100}%`,
                height: `${crop.height * 100}%`,
              }}
            >
              {/* Alignment grid */}
              <div className="absolute inset-0 pointer-events-none grid grid-cols-3 grid-rows-3">
                <div className="border-r border-b border-white/40" />
                <div className="border-r border-b border-white/40" />
                <div className="border-b border-white/40" />
                <div className="border-r border-b border-white/40" />
                <div className="border-r border-b border-white/40" />
                <div className="border-b border-white/40" />
                <div className="border-r border-white/40" />
                <div className="border-r border-white/40" />
                <div />
              </div>

              <div
                className={`absolute top-1 left-1 px-1.5 py-0.5 text-[10px] font-bold text-white rounded-xs pointer-events-none ${handleBg}`}
              >
                {sideLabel}
              </div>

              {/* 4 Corner Handles */}
              {(
                [
                  ['nw', '-top-2 -left-2 cursor-nwse-resize'],
                  ['ne', '-top-2 -right-2 cursor-nesw-resize'],
                  ['sw', '-bottom-2 -left-2 cursor-nesw-resize'],
                  ['se', '-bottom-2 -right-2 cursor-nwse-resize'],
                ] as Array<[RectDragHandle, string]>
              ).map(([handle, posClass]) => (
                <button
                  key={handle}
                  type="button"
                  aria-label={`Resize ${handle}`}
                  onPointerDown={(e) => handleRectPointerDown(e, handle)}
                  className={`absolute w-4 h-4 rounded-xs border-2 border-white shadow ${handleBg} ${posClass}`}
                />
              ))}

              {/* 4 Edge Handles */}
              {(
                [
                  ['n', '-top-1.5 left-1/2 -translate-x-1/2 w-6 h-3 cursor-ns-resize'],
                  ['s', '-bottom-1.5 left-1/2 -translate-x-1/2 w-6 h-3 cursor-ns-resize'],
                  ['w', 'top-1/2 -left-1.5 -translate-y-1/2 w-3 h-6 cursor-ew-resize'],
                  ['e', 'top-1/2 -right-1.5 -translate-y-1/2 w-3 h-6 cursor-ew-resize'],
                ] as Array<[RectDragHandle, string]>
              ).map(([handle, posClass]) => (
                <button
                  key={handle}
                  type="button"
                  aria-label={`Resize ${handle}`}
                  onPointerDown={(e) => handleRectPointerDown(e, handle)}
                  className={`absolute rounded-xs border border-white shadow ${handleBg} ${posClass}`}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
