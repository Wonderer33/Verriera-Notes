import React from 'react';
import { Trash2, X } from 'lucide-react';
import type { UILanguage } from '../types';
import { t } from '../lib/i18n';

export interface PromptOptions {
  title: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmText?: string;
  cancelText?: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  context?: React.ReactNode;
  preview?: string;
}

type ActiveDialog =
  | { kind: 'prompt'; opts: PromptOptions; resolve: (val: string | null) => void }
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (val: boolean) => void };

type Listener = (dialog: ActiveDialog | null) => void;

const listeners = new Set<Listener>();
let currentDialog: ActiveDialog | null = null;

function emit(next: ActiveDialog | null) {
  currentDialog = next;
  listeners.forEach((fn) => fn(next));
}

export function appPrompt(opts: PromptOptions): Promise<string | null> {
  if (currentDialog) {
    if (currentDialog.kind === 'prompt') currentDialog.resolve(null);
    else currentDialog.resolve(false);
  }
  return new Promise((resolve) => {
    emit({ kind: 'prompt', opts, resolve });
  });
}

export function appConfirm(opts: ConfirmOptions): Promise<boolean> {
  if (currentDialog) {
    if (currentDialog.kind === 'prompt') currentDialog.resolve(null);
    else currentDialog.resolve(false);
  }
  return new Promise((resolve) => {
    emit({ kind: 'confirm', opts, resolve });
  });
}

export function DialogHeading({ context, title, cancelText, onCancel }: {
  context?: React.ReactNode; title: string; cancelText?: string; onCancel: () => void;
}) {
  return <div className="modal-header">
    <div>
      {context && <div className="confirm-context">{context}</div>}
      <span className="dialog-title">{title}</span>
    </div>
    <button type="button" className="icon-btn" aria-label={cancelText || 'Cancel'} onClick={onCancel}>
      <X size={15} />
    </button>
  </div>;
}

export const AppDialogHost: React.FC<{ lang: UILanguage }> = ({ lang }) => {
  const [dialog, setDialog] = React.useState<ActiveDialog | null>(currentDialog);
  const [value, setValue] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    const fn: Listener = (d) => {
      setDialog(d);
      if (d?.kind === 'prompt') {
        setValue(d.opts.defaultValue || '');
      }
    };
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  React.useEffect(() => {
    if (dialog?.kind === 'prompt') {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [dialog]);

  if (!dialog) return null;

  const context = dialog.kind === 'confirm' ? dialog.opts.context : null;
  const closeCancel = () => {
    const d = dialog;
    emit(null);
    if (d.kind === 'prompt') d.resolve(null);
    else d.resolve(false);
  };

  const submitPrompt = () => {
    if (dialog.kind !== 'prompt') return;
    const d = dialog;
    const out = value;
    emit(null);
    d.resolve(out);
  };

  const submitConfirm = () => {
    if (dialog.kind !== 'confirm') return;
    const d = dialog;
    emit(null);
    d.resolve(true);
  };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1100 }}
      onClick={closeCancel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeCancel();
        }
      }}
    >
      <div
        className={context ? 'modal-card context-confirm' : 'modal-card'}
        role={dialog.kind === 'confirm' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={dialog.opts.title}
        aria-describedby={dialog.kind === 'confirm' ? 'app-dialog-message' : undefined}
        style={{ width: 'min(420px, 100%)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeading context={context} title={dialog.opts.title} cancelText={dialog.opts.cancelText || t(lang, 'cancel')} onCancel={closeCancel} />

        <div className="modal-body">
          {dialog.kind === 'prompt' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPrompt();
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <label className="field-label">
                {dialog.opts.label && <span>{dialog.opts.label}</span>}
                <input
                  ref={inputRef}
                  className="field-input"
                  placeholder={dialog.opts.placeholder || ''}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={closeCancel}>
                  {dialog.opts.cancelText || t(lang, 'cancel')}
                </button>
                <button type="submit" className="btn btn-primary">
                  {dialog.opts.confirmText || 'OK'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {dialog.opts.preview && <div className="confirm-preview">{dialog.opts.preview}</div>}
              <div id="app-dialog-message" style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
                {dialog.opts.message}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-ghost" autoFocus={dialog.opts.danger} onClick={closeCancel}>
                  {dialog.opts.cancelText || t(lang, 'cancel')}
                </button>
                <button
                  type="button"
                  className={`btn ${dialog.opts.danger ? 'btn-danger' : 'btn-primary'}`}
                  autoFocus={!dialog.opts.danger}
                  onClick={submitConfirm}
                >
                  {context && dialog.opts.danger && <Trash2 size={15} aria-hidden />}
                  {dialog.opts.confirmText || 'OK'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
