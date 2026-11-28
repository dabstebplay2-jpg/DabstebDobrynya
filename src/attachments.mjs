import { inflateRawSync } from 'node:zlib';
const CHARS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeXml(s) { return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, k) => k[0] === '#' ? String.fromCodePoint(k[1]?.toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)) : CHARS[k] || ' '); }
function zipEntry(buf, wanted) {
  // Ищем запись в центральном каталоге ZIP (поддержка обычных DOCX).
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const count = buf.readUInt16LE(end + 10);
  let pos = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count && pos + 46 < buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10), size = buf.readUInt32LE(pos + 20), nameLen = buf.readUInt16LE(pos + 28);
    const extra = buf.readUInt16LE(pos + 30), comment = buf.readUInt16LE(pos + 32), offset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString();
    if (name === wanted && size < 15_000_000 && offset + 30 < buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
      const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
      const payload = buf.subarray(start, start + size);
      return method === 8 ? inflateRawSync(payload,{maxOutputLength:15_000_000}) : method === 0 ? payload : null;
    }
    pos += 46 + nameLen + extra + comment;
  }
  return null;
}
export function fileAsText(file) {
  const name = String(file.name || 'file').slice(0, 150), mime = String(file.mime || '');
  const base64 = String(file.data || '').split(',').pop() || '';
  const buf = Buffer.from(base64, 'base64');
  if (buf.length > 9_000_000) throw new Error(`Файл «${name}» больше 9 МБ.`);
  if (/\.(docx)$/i.test(name)) {
    const xml = zipEntry(buf, 'word/document.xml');
    if (!xml) throw new Error(`Не удалось прочитать DOCX «${name}».`);
    return decodeXml(xml.toString('utf8').replace(/<w:(?:p|tr)\b[^>]*>/g, '\n').replace(/<w:tab\s*\/>/g, '\t').replace(/<[^>]+>/g, '')).slice(0, 95_000);
  }
  if (/^(text\/|application\/(json|xml|javascript|x-yaml))/.test(mime) || /\.(txt|md|csv|json|js|mjs|ts|jsx|tsx|py|html|css|xml|yaml|yml|log|ini|toml|sql|java|cs|cpp|c|h|rs|go|sh|ps1|svg)$/i.test(name)) {
    return buf.toString('utf8').slice(0, 95_000);
  }
  return null;
}
export function isImage(file) { return /^image\/(png|jpeg|webp|gif)$/i.test(String(file.mime || '')) && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(String(file.data || '')); }
export function isPdf(file) { return /^application\/pdf$/i.test(String(file.mime || '')) || /\.pdf$/i.test(String(file.name || '')); }
