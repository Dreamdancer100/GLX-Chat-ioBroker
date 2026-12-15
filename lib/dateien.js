'use strict';
/**
 * Dateien zum Senden laden: Buffer, Pfad, http(s)-URL, data:-URL,
 * iobfile://<adapter.instanz>/<pfad>, iobstate://<id>, iobobject://<id>/<pfad>.
 * Ergebnis: {url, art} (Cloud lädt selbst) oder {data, name, mime, art}.
 */
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.bmp': 'image/bmp',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.zip': 'application/zip',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function artVon(name, mime) {
    const e = path.extname(String(name || '')).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.bmp'].includes(e)) return 'photo';
    if (e === '.gif') return 'animation';
    if (e === '.webp') return 'sticker';
    if (['.mp4', '.mov', '.webm', '.mkv'].includes(e)) return 'video';
    if (['.mp3', '.ogg', '.oga', '.wav', '.m4a'].includes(e)) return 'audio';
    if (e) return 'document';
    if (/^image\/gif/.test(mime || '')) return 'animation';
    if (/^image\//.test(mime || '')) return 'photo';
    if (/^video\//.test(mime || '')) return 'video';
    if (/^audio\//.test(mime || '')) return 'audio';
    return 'document';
}
function mimeVon(name) {
    return MIME[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}
function ausDataUrl(s) {
    const m = String(s).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) return null;
    const mime = m[1] || 'application/octet-stream';
    const data = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
    const ext = Object.keys(MIME).find(k => MIME[k] === mime) || '';
    return { data, mime, name: `datei${ext}`, art: artVon(`x${ext}`, mime) };
}

async function loadFile(adapter, quelle, tiefe = 0) {
    if (tiefe > 5) throw new Error('Zu viele verschachtelte Verweise');
    if (quelle === undefined || quelle === null || quelle === '') throw new Error('Keine Datei angegeben');
    if (Buffer.isBuffer(quelle))
        return { data: quelle, name: 'datei', mime: 'application/octet-stream', art: 'document' };
    if (typeof quelle === 'object') {
        if (quelle.type === 'Buffer' && Array.isArray(quelle.data))
            return loadFile(adapter, Buffer.from(quelle.data), tiefe + 1);
        throw new Error('Unbekanntes Datei-Format');
    }
    const s = String(quelle).trim();
    if (/^https?:\/\//i.test(s)) return { url: s, art: artVon(new URL(s).pathname) };
    if (s.startsWith('data:')) return ausDataUrl(s);
    let m = s.match(/^iobfile:\/\/([^/]+)\/(.+)$/);
    if (m) {
        const r = await adapter.readFileAsync(m[1], m[2]);
        const data = Buffer.isBuffer(r.file) ? r.file : Buffer.from(r.file);
        const name = path.basename(m[2]);
        return { data, name, mime: r.mimeType || mimeVon(name), art: artVon(name, r.mimeType) };
    }
    m = s.match(/^iobstate:\/\/(.+)$/);
    if (m) {
        const st = await adapter.getForeignStateAsync(m[1]);
        if (!st || st.val === null || st.val === undefined) throw new Error(`Datenpunkt ${m[1]} ist leer`);
        if (typeof st.val === 'string') {
            if (st.val.startsWith('data:') || /^(iob\w+|https?):\/\//.test(st.val))
                return loadFile(adapter, st.val, tiefe + 1);
            if (fs.existsSync(st.val)) return loadFile(adapter, st.val, tiefe + 1);
            return { text: st.val };
        }
        return { text: typeof st.val === 'object' ? JSON.stringify(st.val) : String(st.val) };
    }
    m = s.match(/^iobobject:\/\/([^/]+)\/?(.*)$/);
    if (m) {
        const obj = await adapter.getForeignObjectAsync(m[1]);
        let v = obj;
        for (const teil of m[2].split('/').filter(Boolean)) v = v ? v[teil] : undefined;
        if (typeof v === 'string' && (v.startsWith('data:') || /^(iob\w+|https?):\/\//.test(v)))
            return loadFile(adapter, v, tiefe + 1);
        return { text: typeof v === 'object' ? JSON.stringify(v) : String(v) };
    }
    const p = s.replace(/^file:\/\//, '');
    if (!fs.existsSync(p)) throw new Error(`Datei nicht gefunden: ${p}`);
    const name = path.basename(p);
    return { data: fs.readFileSync(p), name, mime: mimeVon(name), art: artVon(name) };
}

module.exports = { loadFile, artVon, mimeVon };
