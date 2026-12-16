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
