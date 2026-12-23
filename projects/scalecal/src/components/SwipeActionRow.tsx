import { useRef, useState } from 'react';
import { Pencil } from 'lucide-react';

interface SwipeActionRowProps {
  onTap: () => void;
  onSwipeEdit: () => void;
  swipeLabel?: string;
  className?: string;
  style?: React.CSSProperties;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Interactive row supporting tap-to-expand and horizontal swipe-to-edit (left or right)
 * with smooth vertical scrolling and zero clutter buttons on the resting row.
 */
export function SwipeActionRow({
  onTap,
  onSwipeEdit,
  swipeLabel = 'Edit',
  className = '',
  style,
  testId,
  children,
}: SwipeActionRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);

  const activePointerId = useRef<number | null>(null);
  const startX = useRef(0);
  const startY = useRef(0);
  const maxAbsDx = useRef(0);
  const horizontalLocked = useRef(false);
  const verticalAborted = useRef(false);

  function resetDrag() {
    activePointerId.current = null;
    horizontalLocked.current = false;
    verticalAborted.current = false;
    setDragging(false);
    setOffsetX(0);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    activePointerId.current = e.pointerId;
    startX.current = e.clientX;
    startY.current = e.clientY;
    maxAbsDx.current = 0;
    horizontalLocked.current = false;
    verticalAborted.current = false;
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (activePointerId.current !== e.pointerId || verticalAborted.current) return;
    const dx = e.clientX - startX.current;
    const dy = e.clientY - startY.current;
    maxAbsDx.current = Math.max(maxAbsDx.current, Math.abs(dx));

    if (!horizontalLocked.current) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        verticalAborted.current = true;
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        horizontalLocked.current = true;
        setDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture errors
        }
      }
    }

    if (horizontalLocked.current) {
      const clamped = Math.max(-96, Math.min(96, dx));
      setOffsetX(clamped);
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (activePointerId.current !== e.pointerId) return;
    const finalDx = e.clientX - startX.current;
    const wasHorizontal = horizontalLocked.current;
    resetDrag();

    if (wasHorizontal && Math.abs(finalDx) >= 52) {
      onSwipeEdit();
    }
  }

  function handleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (maxAbsDx.current >= 10) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    onTap();
  }

  return (
    <div
      data-testid={testId}
      data-no-page-swipe="true"
      className="relative overflow-hidden rounded-[16px] select-none touch-pan-y"
    >
      {/* Revealed swipe action background */}
      {Math.abs(offsetX) > 4 && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-between px-4 text-xs font-semibold"
          style={{
            background: 'var(--chart-area)',
            color: 'var(--ring-cal)',
          }}
        >
          <span className="flex items-center gap-1.5">
            <Pencil className="h-3.5 w-3.5" />
            {swipeLabel}
          </span>
          <span className="flex items-center gap-1.5">
            {swipeLabel}
            <Pencil className="h-3.5 w-3.5" />
          </span>
        </div>
      )}

      {/* Sliding foreground card */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={resetDrag}
        onClick={handleClick}
        className={`relative cursor-pointer ${className}`}
        style={{
          ...style,
          transform: offsetX !== 0 ? `translateX(${offsetX}px)` : undefined,
          transition: dragging ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {children}
      </div>
    </div>
  );
}
