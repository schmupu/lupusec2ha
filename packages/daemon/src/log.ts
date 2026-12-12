type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let current: Level = 'info';

export function setLogLevel(level: string): void {
  if (level in order) current = level as Level;
}

function emit(level: Level, msg: string, extra?: unknown): void {
  if (order[level] < order[current]) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${msg}`;
  (level === 'error' || level === 'warn' ? console.error : console.log)(extra === undefined ? line : `${line} ${String(extra)}`);
}

export const log = {
  debug: (m: string, e?: unknown) => emit('debug', m, e),
  info: (m: string, e?: unknown) => emit('info', m, e),
  warn: (m: string, e?: unknown) => emit('warn', m, e),
  error: (m: string, e?: unknown) => emit('error', m, e),
};

/** `mqtt://user:secret@host:1883` -> `mqtt://host:1883` (the log must not contain credentials). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return url.replace(/\/\/[^@/]*@/, '//');
  }
}
