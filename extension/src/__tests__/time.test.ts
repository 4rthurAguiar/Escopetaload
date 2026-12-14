import { describe, expect, it } from 'vitest';
import { formatTime, parseTime, validateRange } from '../time';

describe('parseTime', () => {
  it.each([
    ['45', 45],
    ['90', 90],
    ['0', 0],
    ['1:30', 90],
    ['01:05', 65],
    ['00:00', 0],
    ['90:00', 5400],
    ['1:02:03', 3723],
    ['10:00:00', 36000],
    [' 2:15 ', 135],
    // Só dígitos: 3+ casas são lidas como relógio
    ['130', 90],
    ['500', 300],
    ['000', 0],
    ['1900', 1140],
    ['0530', 330],
    ['0045', 45],
    ['9959', 5999],
    ['10205', 3725],
    ['011900', 4740],
    ['235959', 86399],
  ])('aceita %j', (raw, seconds) => {
    expect(parseTime(raw)).toBe(seconds);
  });

  it.each(['', '   ', 'abc', '-5', '-1:30', '1:60', '1:5:60', '1:60:00', '1:2:3:4', '1:', ':30', '1.5', '1:3a', '1::2', '160', '1960', '16000', '10260', '1234567', '0000000'])(
    'rejeita %j',
    (raw) => {
      expect(parseTime(raw)).toBeNull();
    },
  );
});

describe('formatTime', () => {
  it.each([
    [0, '00:00'],
    [5, '00:05'],
    [75, '01:15'],
    [75.9, '01:15'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3723, '1:02:03'],
    [36000, '10:00:00'],
  ])('%d -> %s', (seconds, text) => {
    expect(formatTime(seconds)).toBe(text);
  });

  it('volta para o mesmo valor com parseTime', () => {
    for (const s of [0, 59, 61, 3599, 3600, 7322]) expect(parseTime(formatTime(s))).toBe(s);
  });
});

describe('validateRange', () => {
  it('aceita intervalo completo, só início ou só fim', () => {
    expect(validateRange('0:05', '0:12')).toEqual({ ok: true, startTime: 5, endTime: 12 });
    expect(validateRange('1:15', '')).toEqual({ ok: true, startTime: 75, endTime: undefined });
    expect(validateRange('', '2:30')).toEqual({ ok: true, startTime: undefined, endTime: 150 });
    expect(validateRange('0', '1')).toEqual({ ok: true, startTime: 0, endTime: 1 });
    expect(validateRange('1900', '2030')).toEqual({ ok: true, startTime: 1140, endTime: 1230 });
  });

  it.each([
    ['', '', 'Informe o início ou o fim do trecho.'],
    ['  ', ' ', 'Informe o início ou o fim do trecho.'],
    ['abc', '1:00', 'Início inválido. Use mm:ss ou hh:mm:ss.'],
    ['0:10', '1:60', 'Fim inválido. Use mm:ss ou hh:mm:ss.'],
    ['', '0', 'O tempo final deve ser maior que zero.'],
    ['0:30', '0:30', 'O tempo final deve ser maior que o tempo inicial.'],
    ['1:00', '0:59', 'O tempo final deve ser maior que o tempo inicial.'],
  ])('rejeita %j-%j', (start, end, error) => {
    expect(validateRange(start, end)).toEqual({ ok: false, error });
  });
});
