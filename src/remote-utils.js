// Adapted under MIT from ZhangFengshun/dsh-remote-ssh 2.4.57 (commit 78b908d).
// Copyright (c) 2025 dsh-remote-ssh contributors.

export function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

export function shellQuotePath(value) {
  const input = String(value);
  if (input === '~') return '~';
  if (input.startsWith('~/')) return '~/' + shellQuote(input.slice(2));
  return shellQuote(input);
}

export function resolveRemotePath(input, root, pathPosix) {
  const value = String(input || '.');
  const resolved = pathPosix.resolve(root, value);
  const prefix = root === '/' ? '/' : root.replace(/\/+$/, '') + '/';
  if (resolved !== root && !resolved.startsWith(prefix)) throw new Error('Remote path escapes the selected workspace root.');
  return resolved;
}

export function detectRemoteTextFormat(buffer) {
  const data = Buffer.from(buffer);
  const bom = data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  if (!bom && data.length >= 2 && (data[0] === 0xff || data[0] === 0xfe || (data[0] === 0 && data[1] === 0))) {
    throw new Error('UTF-16 and UTF-32 files are not supported for text editing.');
  }
  const body = bom ? data.subarray(3) : data;
  if (body.includes(0)) throw new Error('Binary files cannot be edited as text.');
  new TextDecoder('utf-8', { fatal: true }).decode(body);
  const crlf = (body.toString('binary').match(/\r\n/g) || []).length;
  const lf = (body.toString('binary').match(/(?<!\r)\n/g) || []).length;
  return { bom, lineEnding: crlf > lf ? 'CRLF' : 'LF' };
}

export function encodeRemoteText(content, format) {
  const normalized = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const body = Buffer.from(format.lineEnding === 'CRLF' ? normalized.replace(/\n/g, '\r\n') : normalized, 'utf8');
  return format.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}
