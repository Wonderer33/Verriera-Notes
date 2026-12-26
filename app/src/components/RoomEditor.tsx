import React from 'react';
import { Ban, BookOpen, CheckSquare, Compass, Inbox, Layers, Lightbulb, Sparkles, Sun, X } from 'lucide-react';
import type { Category, Channel, ChannelsDoc, UILanguage } from '../types';
import { t } from '../lib/i18n';
import { api, ApiError } from '../api';
import type { PendingRoom } from '../lib/offlineStore';
import { isNetworkError } from '../lib/sync';
import { isTodoRoom } from '../lib/tasks';

const colors = ['#e5a94c', '#f59e0b', '#34c98b', '#10b981', '#2dd4bf', '#38bdf8', '#60a5fa', '#818cf8', '#a78bfa', '#c084fc', '#f26878'];
const shapes = { dot: '●', ring: '○', square: '■', diamond: '◆', star: '★', heart: '♥', triangle: '▲', hashmark: '#' };
const symbols = { sparkles: Sparkles, inbox: Inbox, 'check-square': CheckSquare, lightbulb: Lightbulb, layers: Layers, 'book-open': BookOpen, compass: Compass, sun: Sun };
const emoji = ['📌','📝','📚','🎬','🎧','💡','🎯','📈','💻','🌍','🧠','🔬','💬','🚀','🔥','🌱'];

export function RoomMark({ icon, color }: { icon?: string; color: string }) {
  if (!icon || icon === 'none') return null;
  const Symbol = Object.hasOwn(symbols, icon) ? symbols[icon as keyof typeof symbols] : null;
  const custom = icon.startsWith('emoji:');
  const shape = Object.hasOwn(shapes, icon) ? shapes[icon as keyof typeof shapes] : shapes.dot;
  return <span aria-hidden="true" className={'room-mark' + (custom ? ' emoji-mark' : '')} style={{ color }}>
    {Symbol ? <Symbol size={14} /> : custom ? icon.slice(6) : shape}
  </span>;
}

export type RoomTarget = { kind: 'room'; item?: Channel; category: string } | { kind: 'category'; item?: Category };

export type RoomFields = PendingRoom['payload'];

export function RoomEditor({ lang, target, defaultColor, onClose, onCreate, onEditPending, onSaved }: {
  lang: UILanguage; target: RoomTarget; defaultColor: string; onClose: () => void;
  /** Creates it, or keeps it on this device until the PC is back. */
  onCreate: (kind: RoomTarget['kind'], fields: RoomFields) => Promise<void>;
  /** Changes one the PC does not have yet. False when the PC does have it. */
  onEditPending: (id: string, fields: Partial<RoomFields>) => Promise<boolean>;
  onSaved: (doc: ChannelsDoc) => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const room = target.kind === 'room';
  const item = target.item;
  const [name, setName] = React.useState(item?.name || '');
  const originalDesc = target.kind === 'room' ? target.item?.description || '' : '';
  const [description, setDescription] = React.useState(originalDesc);
  const [color, setColor] = React.useState(item?.color || defaultColor);
  const initialIcon = item?.icon === 'hash' ? 'dot' : item?.icon;
  const [icon, setIcon] = React.useState(initialIcon || (room ? 'dot' : 'none'));
  const wasTodo = target.kind === 'room' && isTodoRoom(target.item);
  const [todo, setTodo] = React.useState(wasTodo);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const title = t(lang, item ? (room ? 'editRoom' : 'editGroup') : (room ? 'newChannel' : 'newCategory'));
  React.useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')?.select();
    return () => el.close();
  }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const style = { color, icon };
      // Leave untouched translated starter fields in their original language.
      const patch = name.trim() === item?.name ? style : { ...style, name: name.trim() };
      if (target.kind === 'room') {
        if (item) {
          const changes = description === originalDesc ? patch : { ...patch, description: description.trim() };
          // Saved also when only the name changed, so renaming a list does not turn it off.
          const all = todo || wasTodo ? { ...changes, todo } : changes;
          if (await onEditPending(item.id, all)) return;
          onSaved((await api.updateChannel(item.id, all)).channelsDoc);
        } else {
          await onCreate('room', { ...style, name: name.trim(), category: target.category, description: description.trim(), ...(todo ? { todo } : {}) });
        }
      } else {
        if (!item) await onCreate('category', { ...style, name: name.trim() });
        else if (!await onEditPending(item.id, patch)) onSaved((await api.updateCategory(item.id, patch)).channelsDoc);
      }
    } catch (err) {
      setError(isNetworkError(err) ? t(lang, 'offlineNow') : err instanceof ApiError || err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const choice = (key: string, label: string) => (
    <button key={key} type="button" aria-label={label} title={label} aria-pressed={key === icon} onClick={() => setIcon(key)}>
      {key === 'none' ? <Ban size={14} /> : <RoomMark icon={key} color={color} />}
    </button>
  );
  return <dialog ref={dialog} className="modal-card room-editor" aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
    onClick={e => { if (!busy && e.target === e.currentTarget) onClose(); }}>
    <div className="modal-header">{title}
      <button type="button" className="icon-btn" disabled={busy} aria-label={t(lang, 'cancel')} onClick={onClose}><X size={15} /></button>
    </div>
    <form className="modal-body" onSubmit={save}>
      <label className="field-label">{t(lang, room ? 'channelName' : 'categoryNameLabel')}
        <span className="room-name-edit">
          <RoomMark icon={icon} color={color} />
          <input className="field-input" required value={name} onChange={e => setName(e.target.value)}
            placeholder={t(lang, room ? 'channelNamePh' : 'categoryNamePh')} />
        </span>
      </label>
      {room && <label className="field-label">{t(lang, 'description')}
        <input className="field-input" value={description} placeholder={t(lang, 'descriptionPh')} onChange={e => setDescription(e.target.value)} />
      </label>}
      {room && <label className="todo-room-check">
        <input type="checkbox" checked={todo} onChange={e => setTodo(e.target.checked)} />
        <span>{t(lang, 'todoIsRoom')}<small>{t(lang, 'todoIsRoomHint')}</small></span>
      </label>}
      <div className="field-label">{t(lang, 'marker')}
        <div className="mark-grid">
          {choice('none', t(lang, 'noMarker'))}
          {Object.entries(shapes).map(([key, glyph]) => choice(key, glyph))}
          {Object.keys(symbols).map(key => choice(key, key))}
          {emoji.map(glyph => choice('emoji:' + glyph, glyph))}
        </div>
      </div>
      <input className="field-input" aria-label={t(lang, 'pasteEmoji')} placeholder={t(lang, 'pasteEmoji')}
        value={icon.startsWith('emoji:') ? icon.slice(6) : ''}
        onChange={e => {
          const text = e.target.value.trim();
          const first = typeof Intl.Segmenter === 'function'
            ? new Intl.Segmenter().segment(text).containing(0)?.segment
            : Array.from(text)[0];
          setIcon(first ? 'emoji:' + first : 'none');
        }} onFocus={e => e.target.select()} />
      <div className="field-label">{t(lang, 'color')}
        <div className="swatch-row">
          {colors.map(c => <button key={c} type="button" className={'swatch' + (c === color ? ' active' : '')}
            style={{ background: c }} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />)}
          <input type="color" aria-label={t(lang, 'color')} value={color} onChange={e => setColor(e.target.value)} />
        </div>
      </div>
      {error && <span role="alert">{error}</span>}
      <div className="room-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{t(lang, 'cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>{t(lang, item ? 'save' : 'createBtn')}</button>
      </div>
    </form>
  </dialog>;
}
