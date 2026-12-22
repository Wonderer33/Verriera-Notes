import type { UILanguage } from '../types';
import { localeOf, t } from './i18n';

/** Every language Whisper can transcribe (ISO 639-1 codes, plus haw and yue). Mirrors WHISPER_LANGUAGES in the backend. */
export const WHISPER_LANGUAGES = [
  'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja', 'pt', 'tr', 'pl', 'ca', 'nl', 'ar', 'sv', 'it', 'id', 'hi', 'fi', 'vi',
  'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no', 'th', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml', 'cy', 'sk',
  'te', 'fa', 'lv', 'bn', 'sr', 'az', 'sl', 'kn', 'et', 'mk', 'br', 'eu', 'is', 'hy', 'ne', 'mn', 'bs', 'kk', 'sq', 'sw',
  'gl', 'mr', 'pa', 'si', 'km', 'sn', 'yo', 'so', 'af', 'oc', 'ka', 'be', 'tg', 'sd', 'gu', 'am', 'yi', 'lo', 'uz', 'fo',
  'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl', 'mg', 'as', 'tt', 'haw', 'ln', 'ha', 'ba', 'jw', 'su', 'yue',
] as const;

/** 'auto' or one of WHISPER_LANGUAGES; a typo in a language code is a compile error. */
export type DictationLanguage = 'auto' | (typeof WHISPER_LANGUAGES)[number];

/** Whisper's language code as browsers and other services spell it (Whisper's jw is ISO 639-1 jv). */
export function externalLanguageCode(code: string): string {
  return code === 'jw' ? 'jv' : code;
}

/** The language's name in the interface language, e.g. "Spanish" or "испански". */
export function languageName(code: string, uiLang: UILanguage): string {
  try {
    const names = new Intl.DisplayNames([localeOf(uiLang)], { type: 'language' });
    const name = names.of(externalLanguageCode(code));
    if (name && name !== code) return name.charAt(0).toLocaleUpperCase() + name.slice(1);
  } catch {}
  return code.toUpperCase();
}

/** Languages sorted by their displayed name, for a picker. */
export function sortedLanguages(uiLang: UILanguage): { code: string; name: string }[] {
  const collator = new Intl.Collator(localeOf(uiLang));
  return WHISPER_LANGUAGES.map((code) => ({ code, name: languageName(code, uiLang) })).sort((a, b) =>
    collator.compare(a.name, b.name)
  );
}

/** First page of the composer's language menu: auto, the interface language, common picks and the current one. */
export function quickLanguages(current: DictationLanguage, uiLang: UILanguage): DictationLanguage[] {
  return Array.from(new Set<DictationLanguage>(['auto', uiLang, 'en', 'bg', 'es', 'ru', 'de', 'fr', 'it', 'pt', 'pl', current]));
}

/** True when an English-only Whisper model (base.en, small.en) is asked for another language. */
export function englishOnlyConflict(model: string | undefined, language: DictationLanguage): boolean {
  return !!model && model.endsWith('.en') && language !== 'auto' && language !== 'en';
}

/** The localized explanation shown instead of starting a recording that local Whisper would refuse. */
export function englishOnlyConflictMessage(model: string, uiLang: UILanguage): string {
  return t(uiLang, 'englishOnlyConflict').replace('{model}', model);
}

/** The language a live (browser) dictation session listens in when the setting is auto. */
export function liveDictationLanguage(language: DictationLanguage): DictationLanguage {
  return language === 'auto' ? 'en' : language;
}
