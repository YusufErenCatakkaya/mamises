import { useEffect, useState } from 'react';
import { Keyboard, X } from 'lucide-react';
import type { KeyBinding } from '../types';
import { bindingFromKeyboardEvent, bindingFromMouseEvent } from '../lib/keybinds';

interface KeybindButtonProps {
  value: KeyBinding | null;
  onChange: (binding: KeyBinding | null) => void;
  allowClear?: boolean;
  onCapturingChange?: (capturing: boolean) => void;
  compact?: boolean;
}

export function KeybindButton({
  value,
  onChange,
  allowClear = false,
  onCapturingChange,
  compact = false,
}: KeybindButtonProps) {
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    onCapturingChange?.(capturing);
  }, [capturing, onCapturingChange]);

  useEffect(() => {
    if (!capturing) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setCapturing(false);
        return;
      }
      onChange(bindingFromKeyboardEvent(e));
      setCapturing(false);
    };

    const handleMouseDown = (e: MouseEvent) => {
      const binding = bindingFromMouseEvent(e);
      if (!binding) {
        // Left/right click outside cancels capture gracefully
        setCapturing(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onChange(binding);
      setCapturing(false);
    };

    const handleAuxClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('auxclick', handleAuxClick, true);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('auxclick', handleAuxClick, true);
    };
  }, [capturing, onChange]);

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={(e) => {
          e.currentTarget.blur();
          setCapturing((prev) => !prev);
        }}
        className={`inline-flex items-center gap-2 rounded-lg border font-mono text-xs font-semibold transition cursor-pointer ${
          compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
        } ${
          capturing
            ? 'border-amber-400 bg-amber-500/20 text-amber-200 animate-pulse'
            : 'border-zinc-700 bg-zinc-800/90 text-zinc-100 hover:border-zinc-500 hover:bg-zinc-800'
        }`}
        title="Tuş atamak için tıklayın (Klavye veya Mouse yan tuşları)"
      >
        <Keyboard className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span>
          {capturing
            ? 'Tuşa bas (ESC iptal)...'
            : value
              ? value.label
              : 'Atanmamış'}
        </span>
      </button>

      {allowClear && value && !capturing && (
        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            onChange(null);
          }}
          className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
          title="Kısayolu temizle"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
