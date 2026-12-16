/**
 * Nome e pasta do arquivo salvo (Smart Naming enxuto): subpasta padrão em Downloads/, regras por site com template de
 * nome e o nome digitado em Renomear. Tudo vira um caminho relativo seguro para o filename de chrome.downloads.
 */

import type { SiteRule } from './types';

const INVALID = /[<>:"/\\|?*\x00-\x1f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i; // Windows recusa mesmo com extensão (CON.txt)
const MAX_SEGMENT = 140;
// Separadores que sobram quando um placeholder vem vazio: "{canal} - {titulo}" sem canal não vira " - Título"
const SEP = '[\\s\\-–—_·|,]';
const EMPTY = '\u0001'; // marca de placeholder vazio (controle: nunca vem do usuário depois da limpeza)

export interface TemplateVars {
  titulo?: string;
  canal?: string;
  site?: string;
  qualidade?: string;
  /** YYYY-MM-DD; ausente = hoje. */
  data?: string;
}

/** Um nome de pasta ou arquivo válido no Windows (e, por tabela, no Linux/macOS); "" se nada sobrar. */
export function sanitizeSegment(value: string): string {
  const name = value.replace(INVALID, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '');
  const safe = RESERVED.test(name) ? `_${name}` : name;
  return safe.slice(0, MAX_SEGMENT).replace(/[\s.]+$/, '');
}

/**
 * Caminho relativo seguro ("Aulas/Faculdade") ou "". Segmentos "." e ".." somem (o strip de pontos das pontas também
 * os zera), assim como drive (C:) e barras nas pontas: nunca sai de Downloads/.
 */
export function sanitizeSubfolder(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^[a-z]:/i, '').split('/')
    .filter((seg) => seg.trim() !== '.' && seg.trim() !== '..')
    .map(sanitizeSegment).filter(Boolean).join('/');
}

/** Normaliza o domínio de uma regra; aceita "www.site.com", "https://site.com/x" etc. "" se inválido. */
export function normalizeDomain(text: string): string {
  const value = text.trim().toLowerCase();
  try {
    const host = new URL(/^https?:\/\//.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : '';
  } catch {
    return '';
  }
}

/** Regra do domínio exato ou de um domínio pai (youtube.com vale para www.youtube.com); a mais específica vence. */
export function matchSiteRule(rules: SiteRule[], host: string): SiteRule | undefined {
  const h = host.toLowerCase();
  return rules
    .filter((r) => h === r.domain || h.endsWith(`.${r.domain}`))
    .sort((a, b) => b.domain.length - a.domain.length)[0];
}

/** "Sempre baixar apenas áudio neste site": a lista antiga (host exato) ou uma regra por site com audioOnly. */
export const audioOnlyFor = (host: string, sites: string[], rules: SiteRule[]) =>
  sites.includes(host) || !!matchSiteRule(rules, host)?.audioOnly;

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Preenche {titulo} {canal} {site} {qualidade} {data}; "/" no template cria subpasta ("{site}/{titulo}"). */
export function applyTemplate(template: string, vars: TemplateVars): string {
  const values: Record<string, string | undefined> = { titulo: '', canal: '', site: '', qualidade: '', ...vars, data: vars.data || today() };
  const fill = (segment: string) =>
    segment
      // Valor sanitizado: um título "AC/DC" não cria pasta nem escapa de Downloads/
      .replace(/\{(\w+)\}/g, (raw, key: string) => (key in values ? sanitizeSegment(values[key] ?? '') || EMPTY : raw))
      .replace(new RegExp(`${SEP}*${EMPTY}`, 'g'), '') // vazio leva junto o separador antes dele
      .replace(/\(\s*\)|\[\s*\]/g, '')
      .replace(new RegExp(`^${SEP}+|${SEP}+$`, 'g'), '');
  return sanitizeSubfolder(template.replace(/\\/g, '/').split('/').map(fill).join('/'));
}

export interface NamingInput {
  /** Nome do arquivo final no backend: dá a extensão real (.mp4, .mkv, .mp3...). */
  backendFilename?: string;
  title?: string;
  channel?: string;
  host: string;
  quality?: string;
  /** Digitado em Renomear: vence o template. */
  customName?: string;
  rule?: SiteRule;
  defaultSubfolder?: string;
}

/**
 * filename relativo para chrome.downloads.download: nome = Renomear > template da regra > nome do backend, dentro da
 * subpasta da regra ou da padrão. undefined = nada a mudar (o nome do backend direto em Downloads/).
 */
export function resolveDownloadFilename(o: NamingInput): string | undefined {
  const file = o.backendFilename ?? '';
  const ext = file.match(/\.[a-z0-9]{1,5}$/i)?.[0];
  if (!ext) return undefined; // sem a extensão real o nome do backend (Content-Disposition) é o mais seguro
  const stem = file.slice(0, -ext.length);
  const subfolder = sanitizeSubfolder(o.rule?.subfolder || o.defaultSubfolder || '');
  let custom = o.customName?.trim() ?? '';
  if (custom.toLowerCase().endsWith(ext.toLowerCase())) custom = custom.slice(0, -ext.length); // "aula.mp4" não vira .mp4.mp4
  const name = sanitizeSegment(custom) || (o.rule?.template
    ? applyTemplate(o.rule.template, { titulo: o.title || stem, canal: o.channel, site: o.host, qualidade: o.quality })
    : '');
  if (!name && !subfolder) return undefined;
  return [subfolder, `${name || sanitizeSegment(stem) || 'download'}${ext}`].filter(Boolean).join('/');
}
