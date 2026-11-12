/** Tiny DOM helpers. The `bind*` factories cache the last value so per-frame updates touch the DOM only on change. */

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  children?: (Node | string)[] | string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (typeof children === 'string') e.textContent = children;
  else if (children) for (const c of children) e.append(c);
  return e;
}

export function html<T extends HTMLElement = HTMLElement>(markup: string): T {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild as T;
}

export function ref<T extends Element = HTMLElement>(root: ParentNode, name: string): T {
  const e = root.querySelector<T>(`[data-ref="${name}"]`);
  if (!e) throw new Error(`ui: missing [data-ref=${name}]`);
  return e;
}

export const bindText = (el: Element) => {
  let last = '';
  return (v: string) => {
    if (v !== last) {
      last = v;
      el.textContent = v;
    }
  };
};

export const bindClass = (el: Element, cls: string) => {
  let last: boolean | undefined;
  return (on: boolean) => {
    if (on !== last) {
      last = on;
      el.classList.toggle(cls, on);
    }
  };
};

/** Sets `data-<name>` to a string state (CSS styles on `[data-state=...]`). */
export const bindData = (el: HTMLElement, name: string) => {
  let last = '';
  return (v: string) => {
    if (v !== last) {
      last = v;
      el.dataset[name] = v;
    }
  };
};

export const bindVar = (el: HTMLElement, name: string, step = 0.001) => {
  let last = NaN;
  return (v: number) => {
    const q = Math.round(v / step) * step;
    if (q !== last) {
      last = q;
      el.style.setProperty(name, String(+q.toFixed(4)));
    }
  };
};

export const bindAttr = (el: Element, name: string) => {
  let last: string | undefined;
  return (v: string) => {
    if (v !== last) {
      last = v;
      el.setAttribute(name, v);
    }
  };
};
