import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface SwipeSheetProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}

function findScrollableAncestor(target: EventTarget | null, boundary: HTMLElement | null): HTMLElement | null {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== boundary) {
    const style = window.getComputedStyle(el);
    const overflowY = style.overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

export function SwipeSheet({ title, subtitle, onClose, children }: SwipeSheetProps) {
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const startTimeRef = useRef(0);
  const activePointerIdRef = useRef<number | null>(null);
  const touchPullActiveRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isClosingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const dismissAnimated = useCallback(() => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    setIsDragging(false);
    setIsClosing(true);
    closeTimerRef.current = setTimeout(() => {
      onCloseRef.current();
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissAnimated();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismissAnimated]);

  function finishDrag(currentY: number) {
    const elapsed = Math.max(1, performance.now() - startTimeRef.current);
    const velocity = currentY / elapsed; // px/ms
    setIsDragging(false);

    if (currentY > 110 || (currentY > 45 && velocity > 0.45)) {
      dismissAnimated();
    } else {
      setDragY(0);
    }
  }

  // Handle + header pointer drag (works with mouse, pen, and touch)
  function handleHeaderPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button')) return;
    if (isClosingRef.current) return;
    activePointerIdRef.current = e.pointerId;
    startYRef.current = e.clientY;
    startTimeRef.current = performance.now();
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }
  }

  function handleHeaderPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - startYRef.current);
    setDragY(dy);
  }

  function handleHeaderPointerEnd(e: React.PointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - startYRef.current);
    activePointerIdRef.current = null;
    finishDrag(dy);
  }

  // Body touch overscroll drag (pulls sheet down only when inner scroll list is at top)
  function handleBodyTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (isClosingRef.current || e.touches.length !== 1) return;
    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    if (targetEl?.closest('input, textarea, select')) {
      touchPullActiveRef.current = false;
      return;
    }
    const scrollable = findScrollableAncestor(e.target, sheetRef.current);
    if (scrollable && scrollable.scrollTop > 0) {
      touchPullActiveRef.current = false;
      return;
    }
    startXRef.current = e.touches[0].clientX;
    startYRef.current = e.touches[0].clientY;
    startTimeRef.current = performance.now();
    touchPullActiveRef.current = true;
  }

  function handleBodyTouchMove(e: React.TouchEvent<HTMLDivElement>) {
    if (!touchPullActiveRef.current || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - startYRef.current;
    const dx = Math.abs(e.touches[0].clientX - startXRef.current);
    if (dy <= 0) {
      if (isDragging) {
        setIsDragging(false);
        setDragY(0);
      }
      return;
    }
    const scrollable = findScrollableAncestor(e.target, sheetRef.current);
    if (scrollable && scrollable.scrollTop > 0) {
      touchPullActiveRef.current = false;
      setIsDragging(false);
      setDragY(0);
      return;
    }
    const pullThreshold = 24;
    if (!isDragging && dy > pullThreshold && dy > dx * 1.5) {
      setIsDragging(true);
    }
    if (dy > pullThreshold && (isDragging || dy > dx * 1.5)) {
      setDragY(dy - pullThreshold);
    }
  }

  function handleBodyTouchEnd() {
    if (!touchPullActiveRef.current) return;
    touchPullActiveRef.current = false;
    if (isDragging) {
      finishDrag(dragY);
    }
  }

  const backdropAlpha = isClosing ? 0 : Math.max(0.12, 0.65 * (1 - dragY / 360));
  const blurPx = isClosing ? 0 : 4 * Math.max(0, 1 - dragY / 260);
  const blurValue = blurPx > 0.05 ? `blur(${blurPx.toFixed(1)}px)` : 'none';

  return (
    <div
      data-no-page-swipe="true"
      className="fixed inset-0 z-50 flex items-end justify-center transition-colors"
      style={{
        backgroundColor: `rgba(0, 0, 0, ${backdropAlpha.toFixed(3)})`,
        backdropFilter: blurValue,
        WebkitBackdropFilter: blurValue,
        pointerEvents: isClosing ? 'none' : 'auto',
      }}
      onClick={dismissAnimated}
    >
      <div
        ref={sheetRef}
        className="glass-pane flex h-[92dvh] max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[24px] shadow-2xl"
        style={{
          background: 'var(--glass-modal-bg)',
          transform: isClosing ? 'translateY(100%)' : `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag Handle + Header */}
        <div
          className="shrink-0 touch-none select-none cursor-grab active:cursor-grabbing"
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerEnd}
          onPointerCancel={handleHeaderPointerEnd}
        >
          <div className="flex justify-center pt-2.5 pb-1.5">
            <span
              className="h-1 w-10 rounded-full"
              style={{ background: 'var(--glass-muted)', opacity: 0.45 }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-4 pb-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{title}</div>
              {subtitle && (
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  {subtitle}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={dismissAnimated}
              className="glass-btn shrink-0 rounded-xl p-2"
              aria-label={`Close ${title}`}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Full-Height Sheet Content */}
        <div
          className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden px-3.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          onTouchStart={handleBodyTouchStart}
          onTouchMove={handleBodyTouchMove}
          onTouchEnd={handleBodyTouchEnd}
          onTouchCancel={handleBodyTouchEnd}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
