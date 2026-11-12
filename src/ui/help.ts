import { h } from './dom.ts';
import { ICON } from './icons.ts';
import type { HelpBinding } from './types.ts';

export function createHelp(root: HTMLElement, onClose: () => void) {
  const wrap = h('div', 'lt-help lt-ui');
  wrap.tabIndex = -1;
  wrap.style.outline = 'none';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', 'Aide : commandes');
  const body = h('div', 'hp-body');
  const close = h('button', 'hp-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Fermer l’aide');
  close.innerHTML = ICON.close;
  const card = h('div', 'lt-help-card', [
    h('div', 'hp-head', [
      h('div', '', [h('h2', '', 'Aide — commandes'), h('p', '', 'Les touches sont physiques : elles sont au même endroit sur AZERTY et QWERTY. Les libellés suivent votre clavier.')]),
      h('div', 'grow'),
      close,
    ]),
    body,
    h('div', 'hp-foot', []),
  ]);
  const foot = card.querySelector('.hp-foot') as HTMLElement;
  foot.innerHTML = `<span><kbd>H</kbd> ou <kbd>Échap</kbd> pour fermer</span><span><span class="hp-pad">RT</span>commande à la manette</span><span>Souris : glisser pour regarder autour, molette pour zoomer</span>`;
  wrap.append(card);
  root.append(wrap);

  let bindings: readonly HelpBinding[] = [];
  let open = false;

  function render() {
    body.replaceChildren();
    const groups = new Map<string, HelpBinding[]>();
    for (const b of bindings) (groups.get(b.group) ?? groups.set(b.group, []).get(b.group)!).push(b);
    for (const [name, rows] of groups) {
      const g = h('section', 'hp-group', [h('h3', '', name)]);
      for (const b of rows) {
        const keys = h('span', 'hp-keys');
        for (const k of b.keys) keys.append(h('kbd', '', k));
        if (b.pad) keys.append(h('span', 'hp-pad', b.pad));
        g.append(h('div', 'hp-row', [h('span', 'hp-lbl', b.label), keys]));
      }
      body.append(g);
    }
  }

  close.addEventListener('click', onClose);
  wrap.addEventListener('pointerdown', (e) => {
    if (e.target === wrap) onClose();
  });

  return {
    show(b: boolean) {
      if (b === open) return;
      open = b;
      if (b) render();
      wrap.classList.toggle('open', b);
      if (b) wrap.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur?.();
    },
    isOpen: () => open,
    setBindings(b: readonly HelpBinding[]) {
      bindings = b;
      if (open) render();
    },
    dispose() {
      wrap.remove();
    },
  };
}
