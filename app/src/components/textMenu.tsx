import React from 'react';
import { ClipboardPaste, Copy, Scissors, TextSelect } from 'lucide-react';
import { t } from '../lib/i18n';
import type { UILanguage } from '../types';
import type { MenuEntry } from './EntryContextMenu';

/**
 * Where to open the app's right-click menu, or null to leave the browser's own menu alone:
 * with Shift held (spelling suggestions, Inspect) and on touch screens (long-press selects text).
 */
export function menuPoint(e: React.MouseEvent<HTMLElement>): { x: number; y: number } | null {
  if (e.shiftKey || (e.nativeEvent as PointerEvent).pointerType === 'touch') return null;
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  // Opened from the keyboard (menu key or Shift+F10): place it at the element instead.
  const rect = (e.target as Element).getBoundingClientRect();
  return { x: rect.left + 24, y: rect.top + 24 };
}

export interface ClipboardContent {
  text: string;
  html: string;
  images: File[];
}

/** Reads the clipboard for a menu's Paste; null when the browser does not allow it. */
export async function readClipboard(): Promise<ClipboardContent | null> {
  const found: ClipboardContent = { text: '', html: '', images: [] };
  try {
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        const blob = await item.getType(type);
        if (type === 'text/plain') found.text += await blob.text();
        else if (type === 'text/html') found.html += await blob.text();
        else if (type.startsWith('image/')) found.images.push(new File([blob], `image.${type.slice(6).split('+')[0]}`, { type }));
      }
    }
    return found;
  } catch { /* try plain text only */ }
  try {
    return { ...found, text: await navigator.clipboard.readText() };
  } catch {
    return null;
  }
}

/** The writing field under the pointer, for fieldMenuItems. Sliders, checkboxes and the like have no text. */
export function textField(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (target instanceof HTMLTextAreaElement) return target;
  return target instanceof HTMLInputElement && /^(text|search|url|tel|)$/.test(target.type) ? target : null;
}

/** Cut, Copy, Paste and Select all for a writing field such as a title, a search box or a note. */
export function fieldMenuItems(field: HTMLInputElement | HTMLTextAreaElement, lang: UILanguage, onToast: (msg: string) => void): MenuEntry[] {
  const start = field.selectionStart ?? 0;
  const end = field.selectionEnd ?? 0;
  const back = () => { field.focus(); field.setSelectionRange(start, end); };
  const locked = field.readOnly || field.disabled;
  return [
    { key: 'cut', label: t(lang, 'cutText'), icon: <Scissors size={14} />, disabled: locked || start === end, run: () => { back(); document.execCommand('cut'); } },
    { key: 'copy', label: t(lang, 'copySelection'), icon: <Copy size={14} />, disabled: start === end, run: () => { back(); document.execCommand('copy'); } },
    {
      key: 'paste',
      label: t(lang, 'pasteText'),
      icon: <ClipboardPaste size={14} />,
      disabled: locked,
      run: () => void readClipboard().then((clip) => {
        back();
        if (!clip) onToast(t(lang, 'pasteBlocked'));
        else if (clip.text) document.execCommand('insertText', false, field instanceof HTMLTextAreaElement ? clip.text.replace(/\r\n?/g, '\n') : clip.text.trim().replace(/\s*\n\s*/g, ' '));
      }),
    },
    'sep',
    { key: 'all', label: t(lang, 'selectAllText'), icon: <TextSelect size={14} />, disabled: !field.value, run: () => { field.focus(); field.select(); } },
  ];
}
