import React from 'react';

interface Options {
  field: React.RefObject<HTMLTextAreaElement | null>;
  storageKey: string;
  value: unknown; // the box is measured again when this changes
  min: number;
  auto: (el: HTMLTextAreaElement) => number; // how tall the box grows by itself, until the user picks a height
  max: (el: HTMLTextAreaElement) => number; // the tallest it can be dragged
  edge: 'top' | 'bottom'; // the edge that is dragged
  fixed?: boolean; // keep the picked height even for a short text, instead of only growing up to it
}

/** A text box that grows with its text and can be dragged taller, much as useColumnResize does for the panels. */
export function useBoxHeight({ field, storageKey, value, min, auto, max, edge, fixed }: Options) {
  const [dragging, setDragging] = React.useState(false);
  const picked = React.useRef<number | null>(null); // dragged since this box opened
  const opts = React.useRef({ min, auto, max, fixed });
  opts.current = { min, auto, max, fixed };

  const saved = React.useCallback(() => {
    try {
      const n = Number(localStorage.getItem(storageKey));
      return n > 0 ? n : null;
    } catch {
      return null;
    }
  }, [storageKey]);

  const setHeight = React.useCallback((el: HTMLTextAreaElement, height: number) => {
    const { min, max } = opts.current;
    const next = Math.round(Math.max(min, Math.min(max(el), height)));
    el.style.height = `${next}px`;
    return next;
  }, []);

  const fit = React.useCallback(() => {
    const el = field.current;
    if (!el) {
      picked.current = null;
      return;
    }
    const chosen = saved();
    const exact = picked.current ?? (opts.current.fixed ? chosen : null);
    if (exact) {
      setHeight(el, exact);
      return;
    }
    // Measuring makes the box short for a moment, which would move the list it sits in.
    const list = el.closest<HTMLElement>('.stream-scroll');
    const top = list?.scrollTop ?? 0;
    el.style.height = `${opts.current.min}px`;
    const text = el.scrollHeight + el.offsetHeight - el.clientHeight;
    setHeight(el, Math.min(text, chosen ?? opts.current.auto(el)));
    if (list && list.scrollTop !== top) list.scrollTop = top;
  }, [field, saved, setHeight]);

  React.useLayoutEffect(fit, [fit, value]);
  React.useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    const el = field.current;
    if (e.button !== 0 || !el) return;
    e.preventDefault();
    const list = el.closest<HTMLElement>('.stream-scroll');
    const grab = e.clientY - el.getBoundingClientRect()[edge];
    let y = e.clientY;
    let moved = false;
    let frame = 0;
    setDragging(true);
    document.body.classList.add('row-resizing');

    const step = () => {
      frame = requestAnimationFrame(step);
      if (!moved || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      picked.current = setHeight(el, edge === 'bottom' ? y - grab - box.top : box.bottom - (y - grab));
      // Held at the bottom of the list, the box keeps growing until it fills the list with its buttons in view.
      if (edge === 'bottom' && list) {
        const bottom = list.getBoundingClientRect().bottom - 60;
        const more = picked.current < opts.current.max(el) || el.getBoundingClientRect().bottom > bottom;
        if (more && y > bottom) list.scrollTop += Math.min(24, 4 + (y - bottom) / 3);
      }
    };
    const onMove = (ev: PointerEvent) => {
      y = ev.clientY;
      moved = true;
    };
    const onUp = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('row-resizing');
      setDragging(false);
      if (!moved || picked.current === null) return;
      try {
        localStorage.setItem(storageKey, String(picked.current));
      } catch { /* storage unavailable */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    frame = requestAnimationFrame(step);
  };

  const reset = () => {
    picked.current = null;
    try {
      localStorage.removeItem(storageKey);
    } catch { /* storage unavailable */ }
    fit();
  };

  return { dragging, onPointerDown, reset };
}
