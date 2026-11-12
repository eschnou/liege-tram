/**
 * Human labels for physical key codes. Uses `navigator.keyboard.getLayoutMap()` (Chromium) when available so
 * an AZERTY user sees "A" where `KeyQ` sits; otherwise a table, guessing AZERTY from the browser locale.
 */
export type LayoutMapLike = { get(code: string): string | undefined };

const SPECIAL: Record<string, string> = {
  Space: 'Espace',
  Escape: 'Échap',
  Backspace: '⌫',
  Tab: 'Tab',
  Enter: 'Entrée',
  Home: 'Début',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  F1: 'F1',
};

const QWERTY_PUNCT: Record<string, string> = { Period: '.', Comma: ',', Backquote: '`' };
const AZERTY_SWAP: Record<string, string> = { KeyQ: 'A', KeyA: 'Q', KeyW: 'Z', KeyZ: 'W', KeyM: ',', Semicolon: 'M', Comma: ';', Period: ':', Backquote: '²' };

export function guessAzerty(lang: string | undefined): boolean {
  return /^fr-(BE|FR)$/i.test(lang ?? '') || /^fr$/i.test(lang ?? '');
}

export interface KeyLabeler {
  label(code: string): string;
  setMap(m: LayoutMapLike | null): void;
}

export function createKeyLabeler(lang: string | undefined = typeof navigator === 'undefined' ? undefined : navigator.language): KeyLabeler {
  let map: LayoutMapLike | null = null;
  const azerty = guessAzerty(lang);
  return {
    setMap(m) {
      map = m;
    },
    label(code) {
      if (SPECIAL[code]) return SPECIAL[code];
      if (code.startsWith('Digit')) return code.slice(5); // digits are printed on every keycap
      if (/^F\d+$/.test(code)) return code;
      const fromLayout = map?.get(code);
      if (fromLayout) return fromLayout.length === 1 ? fromLayout.toUpperCase() : fromLayout;
      if (azerty && AZERTY_SWAP[code]) return AZERTY_SWAP[code];
      if (code.startsWith('Key')) return code.slice(3);
      return QWERTY_PUNCT[code] ?? code;
    },
  };
}
