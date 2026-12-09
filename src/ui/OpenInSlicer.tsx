import { useEffect, useRef, useState } from 'react';
import { SLICERS, type Slicer } from '../export/openInSlicer';

/** Split button: the main part opens the default slicer, the caret picks another. */
export function OpenInSlicer({ onOpen, disabled, quantity = 1 }: { onOpen: (s: Slicer) => void; disabled: boolean; quantity?: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [def, ...others] = SLICERS;

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const pick = (s: Slicer) => {
    setOpen(false);
    onOpen(s);
  };

  return (
    <div className="split" ref={ref}>
      <button
        className="ghost split-main"
        onClick={() => pick(def.id)}
        disabled={disabled}
        title={
          quantity > 1
            ? `Uploads a temporary 3MF with ${quantity} print copies laid out on the plate (5 minutes) so the slicer can fetch it`
            : 'Uploads a temporary copy (5 minutes) so the slicer can fetch it'
        }
      >
        Open in {def.label}
      </button>
      <button
        className="ghost split-caret"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-label="Choose slicer"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg viewBox="0 0 10 6" width="10" height="6" aria-hidden>
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="split-menu" role="menu">
          {others.map((s) => (
            <button key={s.id} role="menuitem" onClick={() => pick(s.id)}>
              Open in {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
