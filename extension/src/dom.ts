/** Atalhos de DOM do popup e da página de histórico. */

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** document.createElement com propriedades e filhos; textContent nunca interpreta HTML vindo da rede. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const APPEARANCE = { theme: 'dark', fontSize: 'normal', popupSize: 'medium' };

/** Tema, fonte e tamanho do ⚙ viram data-theme/data-font/data-size no <html>; segue mudanças feitas em outra página. */
export function initAppearance(): void {
  const apply = async () => {
    const saved = await chrome.storage.local.get(Object.keys(APPEARANCE));
    const { theme, fontSize, popupSize } = { ...APPEARANCE, ...saved } as typeof APPEARANCE;
    Object.assign(document.documentElement.dataset, { theme, font: fontSize, size: popupSize });
  };
  void apply();
  chrome.storage.local.onChanged.addListener((changes) => {
    if (Object.keys(APPEARANCE).some((key) => key in changes)) void apply();
  });
}
