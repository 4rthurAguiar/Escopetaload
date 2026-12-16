import { describe, expect, it } from 'vitest';
import {
  applyTemplate, audioOnlyFor, matchSiteRule, normalizeDomain, resolveDownloadFilename, sanitizeSegment, sanitizeSubfolder,
} from '../naming';
import type { SiteRule } from '../types';

describe('sanitizeSegment', () => {
  it('troca caracteres inválidos no Windows e controles, colapsa espaços e tira pontos/espaços das pontas', () => {
    expect(sanitizeSegment('  a<b>c:d"e/f\\g|h?i*j\x00k\x1f  ')).toBe('a b c d e f g h i j k');
    expect(sanitizeSegment('..oculto. ')).toBe('oculto');
    expect(sanitizeSegment('...')).toBe('');
  });

  it('nomes reservados do Windows ganham prefixo, inclusive com extensão', () => {
    expect(['CON', 'nul', 'COM1', 'lpt9', 'Aux.txt'].map(sanitizeSegment)).toEqual(['_CON', '_nul', '_COM1', '_lpt9', '_Aux.txt']);
    expect(sanitizeSegment('CONSOLE')).toBe('CONSOLE');
  });

  it('limita o comprimento sem terminar em ponto ou espaço', () => {
    expect(sanitizeSegment('a'.repeat(300))).toHaveLength(140);
    expect(sanitizeSegment(`${'a'.repeat(138)} .b`)).toBe('a'.repeat(138));
  });
});

describe('sanitizeSubfolder', () => {
  it('nunca sai de Downloads/: some com .., ., drive, barras nas pontas e invertidas', () => {
    expect(sanitizeSubfolder('../../Windows/System32')).toBe('Windows/System32');
    expect(sanitizeSubfolder('Aulas/../../x')).toBe('Aulas/x');
    expect(sanitizeSubfolder('C:\\Users\\..\\Aulas\\Faculdade\\')).toBe('Users/Aulas/Faculdade');
    expect(sanitizeSubfolder('/./Aulas//Faculdade/')).toBe('Aulas/Faculdade');
    expect(sanitizeSubfolder(' .. / . ')).toBe('');
    expect(sanitizeSubfolder('NUL/Vídeos?')).toBe('_NUL/Vídeos');
  });
});

describe('regras por site', () => {
  const rules: SiteRule[] = [{ domain: 'youtube.com', subfolder: 'YT' }, { domain: 'music.youtube.com', audioOnly: true }];

  it('casa domínio exato e subdomínios, preferindo o mais específico', () => {
    expect(matchSiteRule(rules, 'www.youtube.com')?.subfolder).toBe('YT');
    expect(matchSiteRule(rules, 'YouTube.com')?.subfolder).toBe('YT');
    expect(matchSiteRule(rules, 'music.youtube.com')?.audioOnly).toBe(true);
    expect(matchSiteRule(rules, 'notyoutube.com')).toBeUndefined();
  });

  it('só áudio pela lista antiga (host exato) ou pela regra', () => {
    expect(audioOnlyFor('music.youtube.com', [], rules)).toBe(true);
    expect(audioOnlyFor('www.youtube.com', [], rules)).toBe(false);
    expect(audioOnlyFor('podcast.fm', ['podcast.fm'], rules)).toBe(true);
  });

  it('normaliza o domínio digitado', () => {
    expect(['www.YouTube.com', 'https://site.com.br/aula?x=1', ' sub.site.com ', 'localhost', '', 'a b.com'].map(normalizeDomain))
      .toEqual(['youtube.com', 'site.com.br', 'sub.site.com', '', '', '']);
  });
});

describe('applyTemplate', () => {
  const vars = { titulo: 'Aula 1', canal: 'Prof. X', site: 'www.youtube.com', qualidade: '720p', data: '2026-12-16' };

  it('preenche os placeholders e cria subpasta com /', () => {
    expect(applyTemplate('{canal} - {titulo}', vars)).toBe('Prof. X - Aula 1');
    expect(applyTemplate('{site}/{titulo} [{qualidade}] {data}', vars)).toBe('www.youtube.com/Aula 1 [720p] 2026-12-16');
    expect(applyTemplate('{data}', { titulo: 'x' })).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('placeholder vazio não deixa separador nem parênteses sobrando', () => {
    expect(applyTemplate('{canal} - {titulo}', { titulo: 'Aula 1' })).toBe('Aula 1');
    expect(applyTemplate('{titulo} - {canal} - {qualidade}', { titulo: 'Aula 1', qualidade: '720p' })).toBe('Aula 1 - 720p');
    expect(applyTemplate('{titulo} ({canal})', { titulo: 'Aula 1' })).toBe('Aula 1');
    expect(applyTemplate('{canal}/{titulo}', { titulo: 'Aula 1' })).toBe('Aula 1');
  });

  it('valores não criam pastas nem escapam de Downloads/', () => {
    expect(applyTemplate('{titulo}', { titulo: '../../AC/DC: Live?' })).toBe('AC DC Live');
    expect(applyTemplate('../{canal}/{titulo}', { titulo: 'x', canal: '..' })).toBe('x');
  });
});

describe('resolveDownloadFilename', () => {
  const base = { backendFilename: 'Aula 1 [abc].mp4', title: 'Aula 1', channel: 'Prof', host: 'www.youtube.com', quality: '720p' };
  const rule: SiteRule = { domain: 'youtube.com', subfolder: 'YouTube', template: '{canal} - {titulo}' };

  it('sem subpasta nem nome: undefined (nome do backend em Downloads/)', () => {
    expect(resolveDownloadFilename(base)).toBeUndefined();
    expect(resolveDownloadFilename({ ...base, defaultSubfolder: ' ../ ' })).toBeUndefined();
  });

  it('subpasta padrão com o nome original do backend', () => {
    expect(resolveDownloadFilename({ ...base, defaultSubfolder: 'EscopetaLoad' })).toBe('EscopetaLoad/Aula 1 [abc].mp4');
  });

  it('precedência: customName > template da regra > nome do backend; subpasta da regra > padrão', () => {
    expect(resolveDownloadFilename({ ...base, rule, defaultSubfolder: 'Padrão' })).toBe('YouTube/Prof - Aula 1.mp4');
    expect(resolveDownloadFilename({ ...base, rule, customName: 'Meu nome' })).toBe('YouTube/Meu nome.mp4');
    expect(resolveDownloadFilename({ ...base, rule: { domain: 'youtube.com', template: '{titulo}' }, defaultSubfolder: 'Padrão' }))
      .toBe('Padrão/Aula 1.mp4');
    expect(resolveDownloadFilename({ ...base, customName: '  ' })).toBeUndefined();
  });

  it('preserva a extensão real e não duplica a digitada', () => {
    expect(resolveDownloadFilename({ ...base, backendFilename: 'x.mkv', customName: 'Aula.MKV' })).toBe('Aula.mkv');
    expect(resolveDownloadFilename({ ...base, backendFilename: 'x.mp3', customName: 'Aula.mp4' })).toBe('Aula.mp4.mp3');
    expect(resolveDownloadFilename({ ...base, backendFilename: 'semextensao', customName: 'Aula' })).toBeUndefined();
  });

  it('customName com caminho ou nome reservado vira um nome só, seguro', () => {
    expect(resolveDownloadFilename({ ...base, customName: '../../evil/CON' })).toBe('evil CON.mp4');
    expect(resolveDownloadFilename({ ...base, customName: 'CON' })).toBe('_CON.mp4');
  });

  it('template com subpasta soma à subpasta da regra; template vazio volta ao nome do backend', () => {
    expect(resolveDownloadFilename({ ...base, rule: { domain: 'youtube.com', subfolder: 'YT', template: '{site}/{titulo}' } }))
      .toBe('YT/www.youtube.com/Aula 1.mp4');
    expect(resolveDownloadFilename({ ...base, channel: undefined, rule: { domain: 'youtube.com', subfolder: 'YT', template: '{canal}' } }))
      .toBe('YT/Aula 1 [abc].mp4');
  });
});
