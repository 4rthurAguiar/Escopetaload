/** Tempos do recorte de trecho: "SS", "MM:SS", "HH:MM:SS" ou só dígitos ("1900" = 19:00) <-> segundos. */

export function parseTime(raw: string): number | null {
  const text = raw.trim();
  if (/^\d{7,}$/.test(text)) return null;
  // 3 a 6 dígitos sem ":" são lidos da direita em pares, como num relógio: 1900 -> 19:00, 10205 -> 1:02:05
  const parts = /^\d{3,6}$/.test(text)
    ? [text.slice(0, -4), text.slice(-4, -2), text.slice(-2)].filter(Boolean)
    : text.split(':');
  if (parts.length > 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  // Só o primeiro campo (minutos ou horas) pode passar de 59
  if (nums.slice(1).some((n) => n >= 60)) return null;
  return nums.reduce((total, n) => total * 60 + n, 0);
}

export function formatTime(seconds: number): string {
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${String(m).padStart(2, '0')}:${s}`;
}

export type RangeResult = { ok: true; startTime?: number; endTime?: number } | { ok: false; error: string };

export function validateRange(startRaw: string, endRaw: string): RangeResult {
  const hasStart = startRaw.trim() !== '';
  const hasEnd = endRaw.trim() !== '';
  if (!hasStart && !hasEnd) return { ok: false, error: 'Informe o início ou o fim do trecho.' };

  const startTime = hasStart ? parseTime(startRaw) : undefined;
  const endTime = hasEnd ? parseTime(endRaw) : undefined;
  if (startTime === null) return { ok: false, error: 'Início inválido. Use mm:ss ou hh:mm:ss.' };
  if (endTime === null) return { ok: false, error: 'Fim inválido. Use mm:ss ou hh:mm:ss.' };
  if (endTime === 0) return { ok: false, error: 'O tempo final deve ser maior que zero.' };
  if (startTime !== undefined && endTime !== undefined && endTime <= startTime) {
    return { ok: false, error: 'O tempo final deve ser maior que o tempo inicial.' };
  }
  return { ok: true, startTime, endTime };
}
