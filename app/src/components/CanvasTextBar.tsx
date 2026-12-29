import React from 'react';
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Minus, Plus, Underline, UnfoldHorizontal } from 'lucide-react';
import type { CanvasNode, UILanguage } from '../types';
import { DOC_FONTS, type DocFont } from '../lib/docPages';
import { DEFAULT_LINES, isBold, stepped, textAlignOf, textFontOf, type TextAlign } from '../lib/canvasText';
import { t } from '../lib/i18n';

interface CanvasTextBarProps {
  node: CanvasNode;
  /** The colour the text has now, as #rrggbb. */
  color: string;
  lang: UILanguage;
  style: React.CSSProperties;
  /** `pushHistory` is false when the change belongs to the same step for Undo as the one before. */
  onChange: (patch: Partial<CanvasNode>, pushHistory?: boolean) => void;
  /** After a list closes, typing goes on in the text. */
  onDone: () => void;
}

/** Formatting for the text that is being typed on a canvas. It applies to all the text of the shape. */
export const CanvasTextBar: React.FC<CanvasTextBarProps> = ({ node, color, lang, style, onChange, onDone }) => {
  const [spacing, setSpacing] = React.useState(false);
  const size = node.fontSize || 13.5;
  // Dragging in the colour picker sends many values. Undo takes them back in one step.
  const pickingRef = React.useRef(false);

  const toggle = (on: boolean, label: string, icon: React.ReactNode, run: () => void) => (
    <button type="button" className={`cv-tool-btn ${on ? 'active' : ''}`} title={label} aria-label={label} aria-pressed={on} onClick={run}>{icon}</button>
  );
  const steps = (label: string, shown: string, less: () => void, more: () => void) => (
    <span className="cv-steps" role="group" aria-label={label} title={label}>
      <button type="button" className="cv-tool-btn" aria-label={`${label} −`} onClick={less}><Minus size={13} /></button>
      <span className="cv-steps-value">{shown}</span>
      <button type="button" className="cv-tool-btn" aria-label={`${label} +`} onClick={more}><Plus size={13} /></button>
    </span>
  );
  const align = (to: TextAlign, label: string, icon: React.ReactNode) => toggle(textAlignOf(node) === to, label, icon, () => onChange({ align: to }));
  const space = (key: 'letterSpacing' | 'wordSpacing' | 'lineHeight', label: string, by: number, min: number, max: number) => {
    const now = node[key] ?? (key === 'lineHeight' ? DEFAULT_LINES : 0);
    return (
      <div className="cv-space-row">
        <span>{label}</span>
        {steps(label, String(now), () => onChange({ [key]: stepped(now, -by, min, max) }), () => onChange({ [key]: stepped(now, by, min, max) }))}
      </div>
    );
  };

  return (
    <div
      className="canvas-text-bar"
      role="toolbar"
      aria-label={t(lang, 'docFormatting')}
      style={style}
      // The buttons leave the cursor in the text, so typing goes on and a phone keeps its keyboard open.
      onMouseDown={(e) => { if (!(e.target as Element).closest('select, input')) e.preventDefault(); }}
    >
      <div className="cv-text-row">
        <select
          className="field-select"
          title={t(lang, 'docFont')}
          aria-label={t(lang, 'docFont')}
          value={textFontOf(node)}
          onChange={(e) => { onChange({ font: e.target.value }); onDone(); }}
        >
          {(Object.keys(DOC_FONTS) as DocFont[]).map((font) => (
            <option key={font} value={font} style={{ fontFamily: DOC_FONTS[font] }}>
              {font === 'sans' ? t(lang, 'docFontSans') : font === 'serif' ? t(lang, 'docFontSerif') : font}
            </option>
          ))}
        </select>
        {steps(t(lang, 'docTextSize'), String(Math.round(size)), () => onChange({ fontSize: stepped(Math.round(size), size > 40 ? -4 : -2, 8, 200) }), () => onChange({ fontSize: stepped(Math.round(size), size >= 40 ? 4 : 2, 8, 200) }))}
        {toggle(isBold(node), `${t(lang, 'fmtBold')} (Ctrl+B)`, <Bold size={15} />, () => onChange({ bold: !isBold(node) }))}
        {toggle(!!node.italic, `${t(lang, 'fmtItalic')} (Ctrl+I)`, <Italic size={15} />, () => onChange({ italic: !node.italic }))}
        {toggle(!!node.underline, `${t(lang, 'fmtUnderline')} (Ctrl+U)`, <Underline size={15} />, () => onChange({ underline: !node.underline }))}
        <input
          type="color"
          className="swatch"
          title={t(lang, 'color')}
          aria-label={t(lang, 'color')}
          value={color}
          onFocus={() => { pickingRef.current = false; }}
          onClick={() => { pickingRef.current = false; }}
          onChange={(e) => {
            onChange(node.type === 'text' ? { stroke: e.target.value } : { textColor: e.target.value }, !pickingRef.current);
            pickingRef.current = true;
          }}
        />
        {align('left', t(lang, 'cvAlignLeft'), <AlignLeft size={15} />)}
        {align('center', t(lang, 'cvAlignCenter'), <AlignCenter size={15} />)}
        {align('right', t(lang, 'cvAlignRight'), <AlignRight size={15} />)}
        <button type="button" className={`cv-tool-btn ${spacing ? 'active' : ''}`} title={t(lang, 'cvSpacing')} aria-label={t(lang, 'cvSpacing')} aria-expanded={spacing} onClick={() => setSpacing(!spacing)}>
          <UnfoldHorizontal size={15} />
        </button>
      </div>
      {spacing && (
        <div className="cv-text-row">
          {space('letterSpacing', t(lang, 'cvLetters'), 0.02, -0.1, 1)}
          {space('wordSpacing', t(lang, 'cvWords'), 0.1, -0.2, 3)}
          {space('lineHeight', t(lang, 'cvLines'), 0.1, 0.8, 4)}
        </div>
      )}
    </div>
  );
};
