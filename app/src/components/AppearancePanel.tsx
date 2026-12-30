import { Check, ChevronDown, ChevronRight, Palette, RotateCcw } from 'lucide-react';
import type { UILanguage } from '../types';
import { t } from '../lib/i18n';
import { TimeInput } from './TimeInput';
import { defaults, fonts, monos, papers, themes, type Appearance, type useAppearance } from '../lib/appearance';

type Props = ReturnType<typeof useAppearance> & { lang: UILanguage; open: boolean; onToggle: () => void };

/** The letters come from the style sheet: a browser that shows plain menus would add them to the name. */
function Swatch({ theme }: { theme: Appearance['theme'] }) {
  const colors = themes[theme];
  return <span aria-hidden="true" className="swatch" style={{ background: colors[0], color: colors[4], borderBottomColor: colors[7] }} />;
}

export function AppearancePanel({ value: a, update, theme: activeTheme, sessionOnly, lang, open, onToggle }: Props) {
  const width = papers[a.paper][a.landscape ? 1 : 0];
  const options = (values: object) => Object.keys(values).map(name => <option key={name}>{name}</option>);
  return (
    <section className="settings-section">
      <button type="button" className="settings-sec-head" aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Palette size={15} style={{ color: 'var(--accent)' }} />
        <span className="settings-sec-title">{t(lang, 'appearance')}</span>
        <span className="memo-badge">{activeTheme} · {a.zoom}%</span>
      </button>
      {open && <div className="settings-sec-body appearance">
        <div className="ap-row"><strong>{t(lang, 'theme')}</strong><small>{t(lang, sessionOnly ? 'storageUnavailable' : 'deviceOnly')}</small></div>
        <label className="ap-check"><input type="checkbox" checked={a.scheduled} onChange={e => update({ scheduled: e.target.checked })} />
          {t(lang, 'scheduleTheme')}
        </label>
        {a.scheduled ? <>
          {(['day', 'night'] as const).map(period => {
            const key = `${period}Theme` as const;
            const start = `${period}Start` as const;
            return <div key={period} className="ap-pair">
              <label>{t(lang, key)}
                <select className="field-select theme-select" value={a[key]} onChange={e => update({ [key]: e.target.value })}>
                  <button type="button"><Swatch theme={a[key]} />{a[key]}</button>
                  {(Object.keys(themes) as Appearance['theme'][]).map(theme => <option key={theme} value={theme}><Swatch theme={theme} />{theme}</option>)}
                </select>
              </label>
              <label>{t(lang, start)}
                <TimeInput lang={lang} className="field-input" value={a[start]} onChange={time => {
                  if (time) update({ [start]: time });
                }} />
              </label>
            </div>;
          })}
          {a.dayStart === a.nightStart && <small role="alert">{t(lang, 'sameStart')}</small>}
        </> : <div className="theme-grid" role="group" aria-label={t(lang, 'theme')}>
          {(Object.keys(themes) as Appearance['theme'][]).map(theme => {
            return (
              <button type="button" key={theme} aria-pressed={a.theme === theme} onClick={() => update({ theme })}>
                <Swatch theme={theme} />
                {theme}
                {a.theme === theme && <Check size={15} />}
              </button>
            );
          })}
        </div>}
        <div className="ap-pair">
          <label>{t(lang, 'font')}
            <select className="field-select" value={a.font} onChange={e => update({ font: e.target.value as Appearance['font'] })}>{options(fonts)}</select>
          </label>
          <label>{t(lang, 'codeFont')}
            <select className="field-select" value={a.mono} onChange={e => update({ mono: e.target.value as Appearance['mono'] })}>{options(monos)}</select>
          </label>
        </div>
        <div className="ap-sample">
          <strong>{t(lang, 'sampleTitle')}</strong>
          <div>{t(lang, 'sampleText')}</div>
          <code>const notes = ['A', 'B', 'C'];</code>
        </div>
        <label className="ap-slider">{t(lang, 'textZoom')}
          <input type="range" min="80" max="175" step="5" value={a.zoom} onChange={e => update({ zoom: e.target.valueAsNumber })} />
          <output>{a.zoom}%</output>
        </label>
        <label className="ap-row">{t(lang, 'layout')}
          <select className="field-select" value={a.density} onChange={e => update({ density: e.target.value as Appearance['density'] })}>
            {(['auto', 'compact', 'comfortable'] as const).map(d => <option key={d} value={d}>{t(lang, d === 'auto' ? 'adaptive' : d)}</option>)}
          </select>
        </label>
        <label className="ap-check"><input type="checkbox" checked={a.page} onChange={e => update({ page: e.target.checked })} />
          {t(lang, 'showPage')}
        </label>
        {a.page && <>
          <div className="ap-pair">
            <label>{t(lang, 'paperSize')}
              <select className="field-select" value={a.paper} onChange={e => update({ paper: e.target.value as Appearance['paper'] })}>{options(papers)}</select>
            </label>
            <label className="ap-check"><input type="checkbox" checked={a.landscape} onChange={e => update({ landscape: e.target.checked })} />{t(lang, 'landscape')}</label>
          </div>
          <label className="ap-slider">{t(lang, 'margins')}
            <input type="range" min="5" max="35" value={a.margin} onChange={e => update({ margin: e.target.valueAsNumber })} />
            <output>{a.margin} mm</output>
          </label>
          <small>{t(lang, 'textWidth')} · {width - a.margin * 2} mm / {width} mm</small>
        </>}
        <button type="button" className="btn" onClick={() => update(defaults)}><RotateCcw size={14} />{t(lang, 'resetAppearance')}</button>
      </div>}
    </section>
  );
}
