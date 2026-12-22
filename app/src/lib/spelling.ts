// The app's own name is not a spelling mistake.
// Browsers with the custom dictionary API (Chromium, being switched on in 2026) learn the word for every
// field. Elsewhere markdownToHtml marks it in Docs, and one-line fields that hold it are not checked.

/** Finds the name in text, in any case and with an English 's. */
export const APP_NAME_RE = /\bverriera(?:['’]s)?\b/gi;

interface PageDictionary { addWords(words: string[]): void }

export function teachSpelling(): void {
  const dictionary = (document as Document & { spellCheckCustomDictionary?: PageDictionary }).spellCheckCustomDictionary;
  if (dictionary) {
    dictionary.addWords(['Verriera', 'verriera', 'VERRIERA', "Verriera's", 'Verriera’s']);
    return;
  }
  const check = (e: Event) => {
    const field = e.target;
    if (!(field instanceof HTMLInputElement)) return;
    const named = field.value.search(APP_NAME_RE) >= 0;
    if (named === !field.spellcheck) return;
    field.spellcheck = !named;
  };
  document.addEventListener('focusin', check);
  document.addEventListener('input', check);
}
