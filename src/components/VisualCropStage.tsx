import React, { useRef, useState } from 'react';
import { NormalizedCropRect, PVC_ASPECT_RATIO } from '../lib/aadhaarPvcEngine';

interface VisualCropStageProps {
  imageUrl: string;
  surfaceWidth: number;
  surfaceHeight: number;
  crop: NormalizedCropRect;
  onChange: (next: NormalizedCropRect) => void;
  lockPvcRatio: boolean;
  targetAspectRatio?: number;
  sideLabel: string;
  accentColor: 'royalblue' | 'saffron';
}

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

const MIN_SIZE = 0.08;

export const VisualCropStage: React.FC<VisualCropStageProps> = ({
  imageUrl,
  surfaceWidth,
  surfaceHeight,
  crop,
  onChange,
  lockPvcRatio,
  targetAspectRatio = PVC_ASPECT_RATIO,
  sideLabel,
  accentColor,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragState, setDragState] = useState<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startCrop: NormalizedCropRect;
    stageW: number;
    stageH: number;
  } | null>(null);

  const surfaceRatio = surfaceWidth / Math.max(1, surfaceHeight);

  const clampRect = (rect: NormalizedCropRect): NormalizedCropRect => {
    const w = Math.max(MIN_SIZE, Math.min(1, rect.width));
    const h = Math.max(MIN_SIZE, Math.min(1, rect.height));
    const x = Math.max(0, Math.min(1 - w, rect.x));
    const y = Math.max(0, Math.min(1 - h, rect.y));
    return { x, y, width: w, height: h };
  };

  const handlePointerDown = (e: React.PointerEvent, handle: DragHandle) => {
    e.preventDefault();
    e.stopPropagation();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragState({
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
      stageW: box.width,
      stageH: box.height,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragState) return;
    e.preventDefault();
    const dx = (e.clientX - dragState.startClientX) / dragState.stageW;
    const dy = (e.clientY - dragState.startClientY) / dragState.stageH;
    const s = dragState.startCrop;

    if (dragState.handle === 'move') {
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

    const h = dragState.handle;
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
    setDragState(null);
  };

  const borderClass = accentColor === 'royalblue' ? 'border-royalblue' : 'border-saffron';
  const handleBg = accentColor === 'royalblue' ? 'bg-royalblue' : 'bg-saffron';

  return (
    <div className="bg-slate-100 border border-slate-200 rounded-xl p-3 flex justify-center overflow-hidden select-none">
      <div
        ref={containerRef}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative inline-block max-w-full touch-none"
        style={{ maxHeight: '62vh' }}
      >
        <img
          src={imageUrl}
          alt={`Document preview for ${sideLabel}`}
          draggable={false}
          className="block max-w-full max-h-[60vh] w-auto h-auto rounded border border-slate-300 bg-white"
        />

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
          onPointerDown={(e) => handlePointerDown(e, 'move')}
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
            ] as Array<[DragHandle, string]>
          ).map(([handle, posClass]) => (
            <button
              key={handle}
              type="button"
              aria-label={`Resize ${handle}`}
              onPointerDown={(e) => handlePointerDown(e, handle)}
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
            ] as Array<[DragHandle, string]>
          ).map(([handle, posClass]) => (
            <button
              key={handle}
              type="button"
              aria-label={`Resize ${handle}`}
              onPointerDown={(e) => handlePointerDown(e, handle)}
              className={`absolute rounded-xs border border-white shadow ${handleBg} ${posClass}`}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
