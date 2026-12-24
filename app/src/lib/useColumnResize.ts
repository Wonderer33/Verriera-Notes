import React from 'react';

interface Options {
  storageKey: string;
  defaultSize: number;
  min: number;
  max: number | (() => number);
  direction: 'left' | 'right'; // 'left' = grows dragging right (left rail); 'right' = grows dragging left (right panel)
  centered?: boolean; // the column stays in the middle, so both of its edges move
}

export function useColumnResize({ storageKey, defaultSize, min, max, direction, centered }: Options) {
  const [customSize, setSize] = React.useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= min) return saved;
    } catch {}
    return null;
  });
  const size = customSize ?? defaultSize;
  const [dragging, setDragging] = React.useState(false);
  const startRef = React.useRef<{ x: number; size: number } | null>(null);

  const getMax = React.useCallback(() => (typeof max === 'function' ? max() : max), [max]);

  const onPointerDown = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>, edge: 'left' | 'right' = direction) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startRef.current = { x: e.clientX, size: Math.min(size, getMax()) };
      setDragging(true);
      document.body.classList.add('col-resizing');

      const onMove = (ev: PointerEvent) => {
        if (!startRef.current) return;
        const delta = (ev.clientX - startRef.current.x) * (centered ? 2 : 1);
        const raw = edge === 'left' ? startRef.current.size + delta : startRef.current.size - delta;
        const clamped = Math.max(min, Math.min(getMax(), Math.round(raw)));
        setSize(clamped);
        try {
          localStorage.setItem(storageKey, String(clamped));
        } catch {}
      };
      const onUp = () => {
        startRef.current = null;
        setDragging(false);
        document.body.classList.remove('col-resizing');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [size, direction, centered, min, getMax, storageKey]
  );

  const reset = React.useCallback(() => {
    setSize(null);
    try {
      localStorage.removeItem(storageKey);
    } catch {}
  }, [storageKey]);

  return { size, setSize, dragging, onPointerDown, reset };
}
