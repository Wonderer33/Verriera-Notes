import React from 'react';
import { Lock, ArrowRight } from 'lucide-react';
import { api, ApiError } from '../api';
import type { UILanguage } from '../types';
import { t } from '../lib/i18n';
import { isNetworkError } from '../lib/sync';
import { VerrieraLogo } from './VerrieraLogo';

interface PairScreenProps {
  lang: UILanguage;
  initialPin?: string;
  onPaired: () => void;
}

export const PairScreen: React.FC<PairScreenProps> = ({ lang, initialPin, onPaired }) => {
  const [pin, setPin] = React.useState(initialPin || '');
  const [error, setError] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const autoTriedRef = React.useRef(false);

  const submitPin = React.useCallback(
    async (value: string) => {
      const clean = value.replace(/\D/g, '').slice(0, 6);
      if (clean.length !== 6) {
        setError(t(lang, 'pairHint'));
        return;
      }
      setSubmitting(true);
      setError('');
      try {
        await api.pairPin(clean);
        onPaired();
      } catch (err: any) {
        setError(
          isNetworkError(err) ? t(lang, 'pairUnreachable')
            : err instanceof ApiError && err.status === 429 ? t(lang, 'pairWait')
            : err instanceof ApiError && err.status === 403 && err.message.startsWith('Incorrect PIN') ? t(lang, 'pairInvalid')
            : err.message || t(lang, 'pairInvalid')
        );
      } finally {
        setSubmitting(false);
      }
    },
    [lang, onPaired]
  );

  React.useEffect(() => {
    if (initialPin && /^\d{6}$/.test(initialPin) && !autoTriedRef.current) {
      autoTriedRef.current = true;
      submitPin(initialPin);
    }
  }, [initialPin, submitPin]);

  return (
    <div className="pair-screen">
      <div className="pair-card">
        <div className="pair-brand">
          <VerrieraLogo size={28} />
          <span>Verriera Notes</span>
        </div>
        <div className="pair-icon">
          <Lock size={18} />
        </div>
        <h1>{t(lang, 'pairPinTitle')}</h1>
        <p>{t(lang, 'pairHint')}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitPin(pin);
          }}
          className="pair-form"
        >
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            placeholder="000000"
            className="pair-input"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          {error && <div className="pair-error">{error}</div>}
          <button type="submit" className="btn btn-primary pair-submit" disabled={submitting || pin.length !== 6}>
            <span>{submitting ? t(lang, 'syncing') : t(lang, 'pairPinBtn')}</span>
            <ArrowRight size={15} />
          </button>
        </form>
      </div>
    </div>
  );
};
