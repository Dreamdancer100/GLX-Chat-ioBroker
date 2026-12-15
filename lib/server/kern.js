'use strict';
/**
 * GLX Chat Server – Kern: Personen, Chats, Nachrichten, Dateien, Zustellung an Bots (Nachbau von lib/Kern.php).
 * © 2026 GLX Tools – glx-tools.de
 */
const fs = require('node:fs');
const path = require('node:path');
const { ChatFehler, jetzt, j, jl, mbs, mblen, hex } = require('./db');
const { t: CS } = require('./texte');

const BOT_ID = 1000000; // Bot-Kennungen nach außen: 1000000 + interne Nummer
const DATEI_GRENZE = 200 * 1024 * 1024;
const TEXT_GRENZE = 16000;

const MIME = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/ogg',
    m4a: 'audio/mp4',
    wav: 'audio/wav',
    flac: 'audio/flac',
    pdf: 'application/pdf',
    txt: 'text/plain',
    json: 'application/json',
    zip: 'application/zip',
    csv: 'text/csv',
    tgs: 'application/x-tgsticker',
};

/** Bildgröße aus den ersten Bytes (PNG, GIF, JPEG, WebP, BMP) */
function bildGroesse(datei) {
    let b;
    try {
        const fd = fs.openSync(datei, 'r');
        b = Buffer.alloc(65536);
        const n = fs.readSync(fd, b, 0, b.length, 0);
        fs.closeSync(fd);
        b = b.subarray(0, n);
    } catch {
        return [0, 0];
    }
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
    if (b.length > 26 && b.toString('ascii', 0, 2) === 'BM') return [b.readInt32LE(18), Math.abs(b.readInt32LE(22))];
    if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
        const art = b.toString('ascii', 12, 16);
        if (art === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
        if (art === 'VP8L') {
            const x = b.readUInt32LE(21);
            return [1 + (x & 0x3fff), 1 + ((x >> 14) & 0x3fff)];
        }
        if (art === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    }
    if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
        let i = 2;
        while (i + 9 < b.length) {
            if (b[i] !== 0xff) {
                i++;
                continue;
            }
            const m = b[i + 1];
            if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m))
                return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
            i += 2 + b.readUInt16BE(i + 2);
        }
    }
    return [0, 0];
}

class Kern {
    constructor(S) {
        this.S = S;
        this.db = S.db;
    }

    /* ------------------------------------------------------------ Personen */

    /** Person zu "u3" / "b2" (Name, Benutzername, Bild) */
    person(t) {
        t = String(t || '');
        let p = { t, id: 0, name: '?', username: '', bild: '', farbe: '', bot: false, sprache: 'de' };
        const n = parseInt(t.slice(1), 10) || 0;
        if (t[0] === 'u') {
            const b = this.db.eins('SELECT id,name,anzeige,email,bild,farbe,sprache,aktiv FROM benutzer WHERE id=?', [
                n,
            ]);
            if (b)
                p = {
                    t,
                    id: b.id,
                    name: b.anzeige !== '' ? b.anzeige : b.name,
                    username: b.name,
                    bild: b.bild !== '' ? `${this.S.pfad}/datei/${b.bild}` : '',
                    farbe: b.farbe,
                    bot: false,
                    sprache: b.sprache || 'de',
                    aktiv: !!b.aktiv,
                };
        } else if (t[0] === 'b') {
            const b = this.db.eins('SELECT * FROM bots WHERE id=?', [n]);
            if (b)
                p = {
                    t,
                    id: BOT_ID + b.id,
                    name: b.name,
                    username: b.username,
                    bild: b.bild !== '' ? `${this.S.pfad}/datei/${b.bild}` : '',
                    farbe: '',
                    bot: true,
                    sprache: 'de',
                    beschreibung: b.beschreibung,
                };
        }
        return p;
    }

    /** Alle Benutzer (für "Neuer Chat") */
    benutzerListe() {
        return this.db
            .alle("SELECT id FROM benutzer WHERE aktiv=1 ORDER BY COALESCE(NULLIF(anzeige,''),name) COLLATE NOCASE")
            .map(r => this.person(`u${r.id}`));
    }

    /** "@name", "u3", "3", "1000002" → Teilnehmer-Kennung */
    finde(wer) {
        wer = String(wer ?? '').trim();
        if (wer === '') return null;
        if (/^[ub]\d+$/.test(wer)) return this.person(wer).name !== '?' ? wer : null;
        if (/^\d+$/.test(wer)) {
            const n = parseInt(wer, 10);
            return n > BOT_ID ? this.finde(`b${n - BOT_ID}`) : this.finde(`u${n}`);
        }
        const w = wer.replace(/^@+/, '');
        const id = this.db.feld(
            "SELECT id FROM benutzer WHERE name=? COLLATE NOCASE OR (email<>'' AND email=? COLLATE NOCASE)",
            [w, w],
        );
        if (id) return `u${id}`;
        const b = this.db.feld('SELECT id FROM bots WHERE username=? COLLATE NOCASE', [w]);
        if (b) return `b${b}`;
        return null;
    }

    /* ------------------------------------------------------------ Chats */

    chat(id) {
        return this.db.eins('SELECT * FROM chats WHERE id=?', [id]);
    }
    mitglied(chat, t) {
        return this.db.eins('SELECT * FROM mitglieder WHERE chat=? AND t=?', [chat, t]);
    }
    mitglieder(chat) {
        return this.db.alle('SELECT * FROM mitglieder WHERE chat=?', [chat]);
    }

    /** Privater Chat zwischen zwei Teilnehmern (legt ihn bei Bedarf an) */
    privat(a, b) {
        const sch = [a, b].sort().join('|');
        const da = this.db.feld('SELECT id FROM chats WHERE schluessel=?', [sch]);
        if (da) return da;
        let art = a[0] === 'b' || b[0] === 'b' ? 'bot' : 'privat';
        if (a === b) art = 'gespeichert';
        this.db.tu('INSERT INTO chats(art,schluessel,erstellt,ersteller,letzte) VALUES(?,?,?,?,?)', [
            art,
            sch,
            jetzt(),
            a,
            jetzt(),
        ]);
        const id = this.db.neueId();
        for (const t of [...new Set([a, b])])
            this.db.tu('INSERT OR IGNORE INTO mitglieder(chat,t,rolle,seit) VALUES(?,?,?,?)', [
                id,
                t,
                'mitglied',
                jetzt(),
            ]);
        return id;
    }

    /** Gruppe oder Kanal anlegen */
    gruppe(art, titel, ersteller, mitglieder, beschreibung = '', sprache = 'de') {
        if (!['gruppe', 'kanal'].includes(art)) throw new ChatFehler('art');
        titel = mbs(titel, 120).trim();
        if (titel === '') throw new ChatFehler(CS('titel_fehlt', sprache));
        this.db.tu(
            'INSERT INTO chats(art,titel,beschreibung,erstellt,ersteller,einladung,letzte) VALUES(?,?,?,?,?,?,?)',
            [art, titel, mbs(beschreibung, 2000), jetzt(), ersteller, hex(9), jetzt()],
        );
        const id = this.db.neueId();
        this.db.tu('INSERT INTO mitglieder(chat,t,rolle,seit) VALUES(?,?,?,?)', [id, ersteller, 'besitzer', jetzt()]);
        for (const t of mitglieder) {
            const f = t !== ersteller ? this.finde(t) : null;
            if (f)
                this.db.tu('INSERT OR IGNORE INTO mitglieder(chat,t,rolle,seit) VALUES(?,?,?,?)', [
                    id,
                    f,
                    'mitglied',
                    jetzt(),
                ]);
        }
        this.system(id, art === 'kanal' ? 'kanal_erstellt' : 'gruppe_erstellt', { wer: ersteller, titel });
        return id;
    }

    /** Kann $t in diesem Chat schreiben? */
    darfSchreiben(chat, m) {
        if (chat.art === 'kanal') return ['besitzer', 'admin'].includes(m.rolle);
        const e = jl(chat.einstellungen, {});
        if (e.nur_admins && chat.art === 'gruppe') return ['besitzer', 'admin'].includes(m.rolle);
        return true;
    }

    /** Bot-Sicht auf einen Chat (Telegram-Form) */
    chatFuerBot(chat, bot) {
        if (chat.art === 'bot') {
            for (const t of String(chat.schluessel).split('|'))
                if (t !== `b${bot}`) {
                    const p = this.person(t);
                    return { id: p.id, type: 'private', first_name: p.name, username: p.username };
                }
        }
        return { id: -chat.id, type: chat.art === 'kanal' ? 'channel' : 'group', title: chat.titel };
    }

    /** chat_id der Bot-API → interne Chat-Nummer */
    chatVonBot(bot, chatId) {
        const s = String(chatId ?? '').trim();
        if (s === '') throw new ChatFehler('chat_id fehlt', 400);
        if (s.startsWith('-')) {
            let id = parseInt(s.slice(1), 10) || 0;
            if (s.startsWith('-100') && s.length > 6 && !this.chat(id)) id = parseInt(s.slice(4), 10) || 0;
            if (!this.mitglied(id, `b${bot}`))
                throw new ChatFehler(`Chat nicht gefunden oder Bot ist kein Mitglied: ${s}`, 400);
            return id;
        }
        const t = this.finde(s);
        if (!t || t[0] !== 'u') throw new ChatFehler(`Chat nicht gefunden: ${s}`, 400);
        if (!this.S.bot.erlaubt(bot, parseInt(t.slice(1), 10)))
            throw new ChatFehler(`Benutzer hat keinen Zugriff auf diesen Bot: ${s}`, 403);
        return this.privat(`b${bot}`, t);
    }

    /* ------------------------------------------------------------ Nachrichten */

    system(chat, was, d = {}) {
        return this.senden(chat, 'sys', { art: 'system', daten: { was, ...d } });
    }

    /** Nachricht ablegen und zustellen. */
    senden(chat, von, f) {
        let text = String(f.text ?? '');
        if (mblen(text) > TEXT_GRENZE) text = mbs(text, TEXT_GRENZE);
        const art = String(f.art || 'text');
        const leer = v =>
            v === undefined ||
            v === null ||
            v === '' ||
            (Array.isArray(v) && !v.length) ||
            (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
        this.db.tu(
            'INSERT INTO nachrichten(chat,von,datum,art,text,format,antwort,weiter,anhaenge,daten,markup,leise,geplant,gruppe,thema,nur) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            [
                chat,
                von,
                jetzt(),
                art,
                text,
                String(f.format || ''),
                Number(f.antwort) || 0,
                leer(f.weiter) ? '' : j(f.weiter),
                leer(f.anhaenge) ? '' : j(f.anhaenge),
                leer(f.daten) ? '' : j(f.daten),
                leer(f.markup) ? '' : j(f.markup),
                f.leise ? 1 : 0,
                Number(f.geplant) || 0,
                String(f.gruppe || ''),
                Number(f.thema) || 0,
                String(f.nur || ''),
            ],
        );
        const id = this.db.neueId();
        if ((Number(f.geplant) || 0) > jetzt()) {
            this.db.takt(chat, 'neu', { id }, von);
            return id;
        }
        this.zustellen(chat, id);
        return id;
    }

    /** Nach dem Ablegen (oder wenn eine geplante Nachricht fällig wird): Liste nach oben, Bots, Push */
    zustellen(chat, id) {
        const n = this.db.eins('SELECT * FROM nachrichten WHERE id=?', [id]);
        if (!n) return;
        this.db.tu('UPDATE chats SET letzte=? WHERE id=?', [jetzt(), chat]);
        if (n.von !== 'sys' && n.von[0] === 'u')
            this.db.tu(
                'UPDATE mitglieder SET gelesen=MAX(gelesen,?), archiv=CASE WHEN stumm=0 THEN 0 ELSE archiv END WHERE chat=? AND t=?',
                [id, chat, n.von],
            );
        this.db.takt(chat, 'neu', { id });
        const c = this.chat(chat);
        for (const m of this.mitglieder(chat)) {
            if (m.t === n.von) continue;
            if (n.nur !== '' && n.nur !== m.t) continue;
            if (m.t[0] === 'b') {
                if (n.von !== 'sys') this.S.bot.nachrichtAnBot(parseInt(m.t.slice(1), 10), c, n);
                continue;
            }
            if (m.archiv && !m.stumm) this.db.tu('UPDATE mitglieder SET archiv=0 WHERE chat=? AND t=?', [chat, m.t]);
            if (!m.stumm && !n.leise && n.von !== 'sys') this.S.push.merken(parseInt(m.t.slice(1), 10), c, n);
        }
    }

    /** Fällige geplante Nachrichten zustellen */
    geplanteFaellig() {
        for (const r of this.db.alle('SELECT id,chat FROM nachrichten WHERE geplant>0 AND geplant<=? LIMIT 50', [
            jetzt(),
        ])) {
            this.db.tu('UPDATE nachrichten SET geplant=0, datum=? WHERE id=?', [jetzt(), r.id]);
            this.zustellen(r.chat, r.id);
        }
    }

    nachricht(id) {
        return this.db.eins('SELECT * FROM nachrichten WHERE id=?', [id]);
    }

    /* ------------------------------------------------------------ Dateien */

    dateiPfad(id) {
        if (!/^[a-f0-9]{24}$/.test(id)) throw new ChatFehler('Datei', 404);
        return path.join(this.db.ordner, 'dateien', id.slice(0, 2), id);
    }

    /** Inhalt (Buffer) ablegen → Datei-Eintrag */
    dateiAblegen(inhalt, name, mime, von) {
        if (inhalt.length > DATEI_GRENZE) throw new ChatFehler(CS('datei_gross'));
        const id = hex(12);
        const p = this.dateiPfad(id);
        fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
        fs.writeFileSync(p, inhalt);
        return this.dateiEintragen(id, p, name, mime, von);
    }
    /** Hochgeladene Datei (tmp) übernehmen */
    dateiUebernehmen(tmp, name, mime, von) {
        if (fs.statSync(tmp).size > DATEI_GRENZE) throw new ChatFehler(CS('datei_gross'));
        const id = hex(12);
        const p = this.dateiPfad(id);
        fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
        try {
            fs.renameSync(tmp, p);
        } catch {
            fs.copyFileSync(tmp, p);
            try {
                fs.unlinkSync(tmp);
            } catch {
                /* egal */
            }
        }
        return this.dateiEintragen(id, p, name, mime, von);
    }
    dateiEintragen(id, p, name, mime, von) {
        name = mbs(
            String(name || 'datei')
                // eslint-disable-next-line no-control-regex
                .replace(/[\x00-\x1f/\\]/g, '_')
                .trim() || 'datei',
            180,
        );
        if (!mime || mime === 'application/octet-stream') mime = this.mimeAus(name);
        let [b, h] = [0, 0];
        if (mime.startsWith('image/')) [b, h] = bildGroesse(p);
        this.db.tu('INSERT INTO dateien(id,name,mime,groesse,erstellt,von,breite,hoehe) VALUES(?,?,?,?,?,?,?,?)', [
            id,
            name,
            mime,
            fs.statSync(p).size,
            jetzt(),
            von,
            b,
            h,
        ]);
        return this.datei(id);
    }
    datei(id) {
        const d = this.db.eins('SELECT * FROM dateien WHERE id=?', [id]);
        return d
            ? { id: d.id, name: d.name, mime: d.mime, groesse: d.groesse, breite: d.breite, hoehe: d.hoehe }
            : null;
    }
    mimeAus(name) {
        const e = (String(name).match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
        return MIME[e] || 'application/octet-stream';
    }
    /** Art eines Anhangs aus dem MIME-Typ */
    artAus(mime, wunsch = '') {
        if (wunsch !== '') return wunsch;
        if (mime === 'image/gif') return 'animation';
        if (mime.startsWith('image/') && mime !== 'image/svg+xml') return 'foto';
        if (mime.startsWith('video/')) return 'video';
        if (mime.startsWith('audio/')) return 'audio';
        return 'datei';
    }

    /** Darf Teilnehmer $t diese Datei sehen? */
    dateiSichtbar(id, t) {
        if (
            this.db.feld('SELECT 1 FROM bots WHERE bild=?', [id]) ||
            this.db.feld('SELECT 1 FROM chats WHERE bild=?', [id]) ||
            this.db.feld('SELECT 1 FROM benutzer WHERE bild=?', [id])
        )
            return true;
        if (String(this.db.feld('SELECT von FROM dateien WHERE id=?', [id]) ?? '') === t) return true;
        return !!this.db.feld(
            "SELECT 1 FROM nachrichten n JOIN mitglieder m ON m.chat=n.chat AND m.t=? WHERE n.anhaenge LIKE ? AND n.geloescht=0 AND (n.nur='' OR n.nur=?) LIMIT 1",
            [t, `%${id}%`, t],
        );
    }

    /** Datei an die Antwort (Node res) ausliefern, mit Range */
    dateiAusliefern(req, res, id, herunterladen = false) {
        const d = this.db.eins('SELECT * FROM dateien WHERE id=?', [id]);
        let p;
        try {
            p = this.dateiPfad(id);
        } catch {
            p = '';
        }
        if (!d || !p || !fs.existsSync(p)) {
            res.writeHead(404);
            res.end();
            return;
        }
        const groesse = fs.statSync(p).size;
        const mime = String(d.mime);
        const sicher = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/|audio\/|application\/pdf|text\/plain)/.test(mime);
        const disp = herunterladen || !sicher ? 'attachment' : 'inline';
        const kopf = {
            'Content-Type': sicher ? mime : 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy':
                "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
            'Cache-Control': 'private, max-age=604800, immutable',
            'Accept-Ranges': 'bytes',
            'Content-Disposition': `${disp}; filename="${String(d.name).replace(/[^A-Za-z0-9._ -]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(d.name)}`,
        };
        let von = 0,
            bis = groesse - 1,
            status = 200;
        const r = String(req.headers.range || '').match(/bytes=(\d*)-(\d*)/);
        if (r && groesse > 0) {
            if (r[1] === '' && r[2] !== '') von = Math.max(0, groesse - parseInt(r[2], 10));
            else {
                von = parseInt(r[1] || '0', 10);
                if (r[2] !== '') bis = Math.min(parseInt(r[2], 10), groesse - 1);
            }
            if (von > bis || von >= groesse) {
                res.writeHead(416, { 'Content-Range': `bytes */${groesse}` });
                res.end();
                return;
            }
            status = 206;
            kopf['Content-Range'] = `bytes ${von}-${bis}/${groesse}`;
        }
        kopf['Content-Length'] = bis - von + 1;
        res.writeHead(status, kopf);
        if (req.method === 'HEAD' || groesse === 0) {
            res.end();
            return;
        }
        fs.createReadStream(p, { start: von, end: bis }).pipe(res);
    }
}

module.exports = { Kern, BOT_ID, DATEI_GRENZE, TEXT_GRENZE };
