import React from 'react';
import { footnoteToHtml, footnoteToMarkdown } from '../lib/docMarkdown';
import { DOC_FONTS, NORMAL_SIZE, NUMBER_PLACES, TEXT_SIZES, type DocFont, type DocPrefs, type NumberPlace, type PageBox } from '../lib/docPages';
import { t, type MessageKey } from '../lib/i18n';
import type { UILanguage } from '../types';

interface NoteProps {
  label: string;
  number: number;
  text: string;
  paged: boolean;
  readOnly: boolean;
  spelling: boolean;
  lang: UILanguage;
  onText: (label: string, text: string) => void;
  onBack: (label: string) => void;
  /** Backspace in an empty footnote. */
  onRemove: (label: string) => void;
  onLeave: () => void;
}

/** One footnote. Its text is read from the page after each change, like the doc itself. */
const DocNote: React.FC<NoteProps> = React.memo(({ label, number, text, paged, readOnly, spelling, lang, onText, onBack, onRemove, onLeave }) => {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const shown = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    if (!ref.current || shown.current === text) return;
    ref.current.innerHTML = footnoteToHtml(text);
    shown.current = text;
  }, [text]);
  return (
    <>
      {paged && <div className="doc-note-space" aria-hidden />}
      <div className={`doc-note ${paged ? 'paged' : ''}`} data-fn={label}>
        <button type="button" tabIndex={-1} className="doc-note-num" title={t(lang, 'docFootnoteBack')} aria-label={`${t(lang, 'docFootnoteBack')}: ${number}`} onClick={() => onBack(label)}>{number}</button>
        <div
          ref={ref}
          className="doc-note-text"
          contentEditable={!readOnly}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={`${t(lang, 'docFootnote')} ${number}`}
          data-placeholder={t(lang, 'docFootnotePh')}
          spellCheck={spelling}
          onInput={(e) => {
            const el = e.currentTarget;
            // An emptied field keeps a <br>, which would hide the hint.
            if (!el.textContent && el.innerHTML) el.innerHTML = '';
            shown.current = footnoteToMarkdown(el);
            onText(label, shown.current);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              document.execCommand('insertLineBreak');
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onBack(label);
            } else if (e.key === 'Backspace' && !e.currentTarget.textContent && !readOnly) {
              e.preventDefault();
              onRemove(label);
            }
          }}
          onPaste={(e) => {
            e.preventDefault();
            const lines = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').trim().split(/\n+/);
            lines.forEach((line, i) => {
              if (i) document.execCommand('insertLineBreak');
              document.execCommand('insertText', false, line);
            });
          }}
          onBlur={onLeave}
        />
      </div>
    </>
  );
});

export const DocNotes: React.FC<Omit<NoteProps, 'label' | 'number' | 'text'> & { labels: string[]; notes: ReadonlyMap<string, string> }> = ({ labels, notes, ...props }) => {
  if (!labels.length) return null;
  const list = labels.map((label, i) => <DocNote key={label} label={label} number={i + 1} text={notes.get(label) || ''} {...props} />);
  return props.paged ? <div className="doc-notes-paged">{list}</div> : <section className="doc-notes" aria-label={t(props.lang, 'docFootnotes')}>{list}</section>;
};

/** The footnotes as a plain list at the end, for printing from the page view. */
export const PrintedNotes: React.FC<{ labels: string[]; notes: ReadonlyMap<string, string> }> = ({ labels, notes }) => (labels.length ? (
  <section className="doc-notes doc-notes-print" aria-hidden>
    {labels.map((label, i) => (
      <div key={label} className="doc-note">
        <span className="doc-note-num">{i + 1}</span>
        <div className="doc-note-text" dangerouslySetInnerHTML={{ __html: footnoteToHtml(notes.get(label) || '') }} />
      </div>
    ))}
  </section>
) : null);

export const PageNumbers: React.FC<{ pages: number; box: PageBox; prefs: DocPrefs }> = ({ pages, box, prefs }) => {
  if (prefs.numbers === 'none') return null;
  return (
    <div className="doc-page-numbers" aria-hidden>
      {Array.from({ length: pages }, (_, i) => (i || prefs.first) && (
        <span
          key={i}
          className={prefs.numbers}
          style={{
            left: (i % box.cols) * (box.width + box.gap),
            top: Math.floor(i / box.cols) * (box.height + box.gap) + (prefs.numbers.startsWith('top') ? 0 : box.height - box.margin),
            width: box.width,
            height: box.margin,
            padding: `0 ${box.margin}px`,
          }}
        >
          {prefs.total ? `${i + 1} / ${pages}` : i + 1}
        </span>
      ))}
    </div>
  );
};

const PLACE_NAME: Record<NumberPlace, MessageKey> = {
  'bottom-center': 'docNumBottomCenter', 'bottom-left': 'docNumBottomLeft', 'bottom-right': 'docNumBottomRight',
  'top-center': 'docNumTopCenter', 'top-left': 'docNumTopLeft', 'top-right': 'docNumTopRight', none: 'docNumNone',
};

/** What is in the menu of the settings button at the top right of a doc. */
export const DocSettings: React.FC<{
  prefs: DocPrefs;
  onChange: (patch: Partial<DocPrefs>) => void;
  lang: UILanguage;
  paged: boolean;
  canPage: boolean;
  /** Whether this doc's page has a title. */
  title: boolean;
  onTitle?: (show: boolean) => void;
}> = ({ prefs, onChange, lang, paged, canPage, title, onTitle }) => {
  const choice = <K extends keyof DocPrefs>(key: K, label: MessageKey, options: [DocPrefs[K], MessageKey][]) => (
    <label className="doc-setting">
      <span>{t(lang, label)}</span>
      <select className="field-select" value={String(prefs[key])} onChange={(e) => onChange({ [key]: e.target.value } as Partial<DocPrefs>)}>
        {options.map(([value, name]) => <option key={String(value)} value={String(value)}>{t(lang, name)}</option>)}
      </select>
    </label>
  );
  const check = (key: 'total' | 'first' | 'spelling', label: MessageKey) => (
    <label className="doc-setting-check">
      <input type="checkbox" checked={prefs[key]} onChange={(e) => onChange({ [key]: e.target.checked })} />
      <span>{t(lang, label)}</span>
    </label>
  );
  return (
    <>
      <h3>{t(lang, 'docSettings')}</h3>
      {onTitle && (
        <label className="doc-setting-check">
          <input type="checkbox" checked={title} onChange={(e) => onTitle(e.target.checked)} />
          <span>{t(lang, 'docTitle')}</span>
        </label>
      )}
      {choice('numbers', 'docPageNumbers', NUMBER_PLACES.map((p) => [p, PLACE_NAME[p]]))}
      {prefs.numbers !== 'none' && check('total', 'docNumTotal')}
      {prefs.numbers !== 'none' && check('first', 'docNumFirst')}
      {prefs.numbers !== 'none' && !paged && <p>{t(lang, 'docNumHint')}</p>}
      <hr />
      {canPage && choice('layout', 'layout', [['two', 'docTwoPages'], ['one', 'docSinglePage'], ['wide', 'docOnePage']])}
      <label className="doc-setting">
        <span>{t(lang, 'docFont')}</span>
        <select className="field-select" value={prefs.font} onChange={(e) => onChange({ font: e.target.value as DocFont })}>
          {(Object.keys(DOC_FONTS) as DocFont[]).map((font) => (
            <option key={font} value={font} style={{ fontFamily: DOC_FONTS[font] }}>
              {font === 'sans' ? t(lang, 'docFontSans') : font === 'serif' ? t(lang, 'docFontSerif') : font}
            </option>
          ))}
        </select>
      </label>
      <label className="doc-setting">
        <span>{t(lang, 'docTextSize')}</span>
        <select className="field-select" value={prefs.size} onChange={(e) => onChange({ size: Number(e.target.value) })}>
          {TEXT_SIZES.map((size) => <option key={size} value={size}>{size}{size === NORMAL_SIZE && ` · ${t(lang, 'docSizeNormal')}`}</option>)}
        </select>
      </label>
      {check('spelling', 'docSpelling')}
    </>
  );
};
