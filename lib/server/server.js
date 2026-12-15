'use strict';
const timer = require('../timer');
/**
 * GLX Chat Server im ioBroker-Adapter: der komplette Chat (Chats, Gruppen, Bots, Menü, Bot-API) ohne GLX Cloud.
 * Gleiche Wege wie das Cloud-Modul, damit GLX Chat Menü, Node-RED Relay, Windows und Handy unverändert laufen:
 *   /            Chat im Browser (Anmeldung über Sitzung)          /api, /m/chat/api   Schnittstelle der Oberfläche
 *   /api/bot/v1/<methode>, /api/bot/bot<schlüssel>/<methode>      (auch unter /m/chat/…)
 *   /login/v2    Anmeldung für Programme (App-Passwort)            /api/status          Prüfen
 * © 2026 GLX Tools – glx-tools.de
 */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Db, ChatFehler, j, hex } = require('./db');
const { Kern, DATEI_GRENZE } = require('./kern');
const { Bot, BotApi } = require('./bot');
const { Menue } = require('./menue');
const { Push } = require('./push');
const { Ui } = require('./ui');
const { Konten } = require('./konten');
const seiten = require('./seiten');

const WEB = path.join(__dirname, '..', '..', 'chatweb');
const TYPEN = {
    js: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
    png: 'image/png',
    svg: 'image/svg+xml',
    json: 'application/json',
    ico: 'image/x-icon',
    webmanifest: 'application/manifest+json',
    woff2: 'font/woff2',
    html: 'text/html; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    webp: 'image/webp',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
};
const COOKIE = 'glxchat_s';

/** Heimnetz-Adressen (für die Ersteinrichtung) */
function lokal(ip) {
    ip = String(ip || '').replace(/^::ffff:/, '');
    return (
        ip === '::1' ||
        /^127\./.test(ip) ||
        /^10\./.test(ip) ||
        /^192\.168\./.test(ip) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
        /^(fc|fd|fe80)/i.test(ip)
    );
}

class ChatServer {
    /** opt: { ordner, port, bind, version, log, externeAdresse, ereignis(name, daten) } */
    constructor(opt) {
        this.opt = opt;
        this.log = opt.log || { info() {}, warn() {}, error() {}, debug() {} };
        const S = (this.S = { log: this.log, version: opt.version || '0.0.0', pfad: '', ereignis: opt.ereignis });
        S.db = new Db(opt.ordner);
        S.basis = () => (this.opt.externeAdresse || this.herkunft || '').replace(/\/+$/, '');
        S.kern = new Kern(S);
        S.bot = new Bot(S);
        S.menue = new Menue(S);
        S.push = new Push(S);
        S.konten = new Konten(S);
        this.pruefNonce = new Map();
    }

    get db() {
        return this.S.db;
    }

    starten() {
        return new Promise((res, rej) => {
            this.server = http.createServer((req, rsp) =>
                this.anfrage(req, rsp).catch(e => {
                    this.log.error(`Chat-Server: ${e.stack || e}`);
                    if (!rsp.headersSent) {
                        rsp.writeHead(500, { 'Content-Type': 'text/plain' });
                        rsp.end('Interner Fehler');
                    } else rsp.destroy();
                }),
            );
            this.server.requestTimeout = 0;
            this.server.headersTimeout = 30000;
            this.server.keepAliveTimeout = 65000;
            this.server.on('error', rej);
            this.server.listen(this.opt.port || 8096, this.opt.bind || '0.0.0.0', () => {
                this.server.off('error', rej);
                res();
            });
            this.takt = timer.interval(() => {
                try {
                    this.S.kern.geplanteFaellig();
                    this.S.menue.zeitueberschreitung();
                } catch (e) {
                    this.log.warn(`Chat-Server Aufgaben: ${e.message}`);
                }
            }, 2000);
        });
    }

    stoppen() {
        timer.clearInt(this.takt);
        return new Promise(res => {
            if (!this.server) {
                this.S.db.schliessen();
                return res();
            }
            this.server.close(() => {
                this.S.db.schliessen();
                res();
            });
            this.server.closeAllConnections?.();
        });
    }

    /* ------------------------------------------------------------ Hilfen */

    static ip(req) {
        return String(req.socket.remoteAddress || '');
    }
    static istHttps(req) {
        return (
            !!req.socket.encrypted ||
            /^https$/i.test(
                String(req.headers['x-forwarded-proto'] || '')
                    .split(',')[0]
                    .trim(),
            )
        );
    }
    static herkunft(req) {
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
            .split(',')[0]
            .trim();
        return host ? `${ChatServer.istHttps(req) ? 'https' : 'http'}://${host}` : '';
    }
    static cookies(req) {
        const o = {};
        for (const t of String(req.headers.cookie || '').split(';')) {
            const i = t.indexOf('=');
            if (i > 0) o[t.slice(0, i).trim()] = decodeURIComponent(t.slice(i + 1).trim());
        }
        return o;
    }
    static json(rsp, d, status = 200) {
        rsp.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        });
        rsp.end(j(d));
    }
    static html(rsp, html, status = 200, kopf = {}) {
        rsp.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'same-origin',
            'Content-Security-Policy':
                "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; form-action 'self'",
            ...kopf,
        });
        rsp.end(html);
    }
    static weiter(rsp, ziel, kopf = {}) {
        rsp.writeHead(303, { Location: ziel, 'Cache-Control': 'no-store', ...kopf });
        rsp.end();
    }
    static koerper(req, grenze = 2 * 1048576) {
        return new Promise((res, rej) => {
            const teile = [];
            let n = 0;
            req.on('data', c => {
                n += c.length;
                if (n > grenze) {
                    rej(new ChatFehler('Anfrage zu groß', 413));
                    req.destroy();
                    return;
                }
                teile.push(c);
            });
            req.on('end', () => res(Buffer.concat(teile)));
            req.on('error', rej);
        });
    }
    static formular(buf) {
        return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
    }

    cookieSetzen(req, wert, alter) {
        return `${COOKIE}=${wert}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${alter}${ChatServer.istHttps(req) ? '; Secure' : ''}`;
    }

    /** Wer fragt? Sitzung (Cookie) oder App-Passwort (Basic/Bearer) */
    wer(req) {
        const auth = String(req.headers.authorization || '');
        let m;
        if ((m = auth.match(/^Basic\s+(.+)$/i))) {
            const roh = Buffer.from(m[1], 'base64').toString('utf8');
            const i = roh.indexOf(':');
            const b = i > 0 ? this.S.konten.appPasswort(roh.slice(0, i), roh.slice(i + 1)) : null;
            return b ? { benutzer: b, art: 'app' } : null;
        }
        if ((m = auth.match(/^Bearer\s+(.+)$/i))) {
            const b = this.S.konten.appPasswort(null, m[1].trim());
            return b ? { benutzer: b, art: 'app' } : null;
        }
        const s = this.S.konten.sitzung(ChatServer.cookies(req)[COOKIE]);
        return s ? { benutzer: s.benutzer, art: 'sitzung', csrf: s.csrf } : null;
    }

    /* ------------------------------------------------------------ Verteiler */

    async anfrage(req, rsp) {
        const url = new URL(req.url, 'http://x');
        let weg = url.pathname.replace(/\/{2,}/g, '/');
        const herk = ChatServer.herkunft(req);
        if (herk && !/^https?:\/\/(127\.|localhost)/.test(herk)) this.herkunft = herk;
        // Cloud-Form /m/chat/… wie im Cloud-Modul
        if (weg === '/m/chat') weg = '/';
        else if (weg.startsWith('/m/chat/')) weg = weg.slice(7);
        const ab = new AbortController();
        rsp.on('close', () => ab.abort());

        if (weg === '/api/status' || weg === '/status.php')
            return ChatServer.json(rsp, {
                ok: true,
                produkt: 'glx-chat-server',
                version: this.S.version,
                installed: true,
                maintenance: false,
                eingerichtet: this.S.konten.anzahl() > 0,
            });
        if (
            (m => m && (ChatServer.json(rsp, { ok: this.pruefNonce.has(m[1]) }), true))(
                weg.match(/^\/api\/pruefen\/([a-f0-9]{32})$/),
            )
        )
            return;
        if (weg.startsWith('/web/')) return this.statisch(req, rsp, weg.slice(5));
        if (weg === '/favicon.ico' || weg === '/apple-touch-icon.png') return this.statisch(req, rsp, weg.slice(1));
        if (weg.startsWith('/api/bot/')) return this.botApi(req, rsp, weg.slice(8), url, ab.signal);
        if (weg.startsWith('/bot')) return this.botApi(req, rsp, weg, url, ab.signal);
        if (weg === '/login/v2') return this.flowStart(req, rsp);
        if (weg === '/login/v2/poll') return this.flowPoll(req, rsp);
        if (weg.startsWith('/login/v2/flow/')) return this.flowSeite(req, rsp, weg.slice(15), url);
        if (weg === '/api/apppasswoerter' || weg.startsWith('/api/apppasswoerter/')) return this.appPw(req, rsp, weg);
        if (weg === '/api' || weg === '/api/') return this.uiApi(req, rsp, ab.signal);
        if (weg === '/hochladen' || weg === '/hochladen/') return this.hochladen(req, rsp);
        let m;
        if ((m = weg.match(/^\/datei\/([a-f0-9]{24})$/))) {
            const w = this.wer(req);
            if (!w) {
                rsp.writeHead(401);
                return rsp.end();
            }
            if (!this.S.kern.dateiSichtbar(m[1], `u${w.benutzer.id}`)) {
                rsp.writeHead(404);
                return rsp.end();
            }
            return this.S.kern.dateiAusliefern(req, rsp, m[1], url.searchParams.has('dl'));
        }
        if (weg === '/anmelden') return this.anmeldenSeite(req, rsp, url);
        if (weg === '/abmelden') {
            this.S.konten.sitzungEnde(ChatServer.cookies(req)[COOKIE]);
            return ChatServer.weiter(rsp, ChatServer.sicher(url.searchParams.get('weiter')), {
                'Set-Cookie': this.cookieSetzen(req, '', 0),
            });
        }
        if (weg === '/einrichten') return this.einrichten(req, rsp);
        if ((m = weg.match(/^\/einladung\/([A-Za-z0-9_-]{10,64})$/))) return this.einladung(req, rsp, m[1]);
        if (weg === '/' || weg === '/index.html') return this.seite(req, rsp, url);
        rsp.writeHead(404, { 'Content-Type': 'text/plain' });
        rsp.end('Not Found');
    }

    static sicher(z) {
        z = String(z || '/');
        return z.startsWith('/') && !z.startsWith('//') ? z : '/';
    }

    statisch(req, rsp, rel) {
        const f = path.resolve(WEB, rel);
        if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
            rsp.writeHead(404);
            return rsp.end();
        }
        const st = fs.statSync(f);
        const etag = `"${this.S.version}-${st.mtimeMs.toString(16)}-${st.size.toString(16)}"`;
        if (String(req.headers['if-none-match'] || '').trim() === etag) {
            rsp.writeHead(304, { ETag: etag });
            return rsp.end();
        }
        rsp.writeHead(200, {
            'Content-Type': TYPEN[path.extname(f).slice(1).toLowerCase()] || 'application/octet-stream',
            ETag: etag,
            'Cache-Control': 'public, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
            'Content-Length': st.size,
        });
        if (req.method === 'HEAD') return rsp.end();
        fs.createReadStream(f).pipe(rsp);
    }

    /* ------------------------------------------------------------ Seiten */

    seite(req, rsp, url) {
        if (this.S.konten.anzahl() === 0) return ChatServer.weiter(rsp, '/einrichten');
        const w = this.wer(req);
        if (!w || w.art !== 'sitzung')
            return ChatServer.html(rsp, seiten.anmelden(req, { weiter: url.pathname + url.search }));
        const v = `${this.S.version}-${Math.max(
            ...['chat.js', 'chat.css'].map(d => {
                try {
                    return fs.statSync(path.join(WEB, d)).mtimeMs;
                } catch {
                    return 0;
                }
            }),
        ).toString(16)}`;
        const start = {
            api: '/api',
            hoch: '/hochladen',
            modul: '',
            basis: '',
            csrf: w.csrf,
            version: this.S.version,
            web: '/web',
            logo: '/web/icon-192.png',
            rahmen: url.searchParams.get('rahmen') === 'glx-cloud',
            sprache: w.benutzer.sprache || 'de',
            chat: parseInt(url.searchParams.get('chat') || '0', 10) || 0,
            server: 'iobroker',
        };
        const html = fs
            .readFileSync(path.join(WEB, 'index.html'), 'utf8')
            .replace('{{START}}', seiten.esc(JSON.stringify(start)))
            .replaceAll('{{V}}', v)
            .replaceAll('{{WEB}}', '/web');
        rsp.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'same-origin',
            'Content-Security-Policy':
                "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-src https://www.openstreetmap.org; frame-ancestors *; base-uri 'self'; form-action 'self'",
            'Permissions-Policy': 'microphone=(self), geolocation=(self), camera=(self)',
        });
        rsp.end(html);
    }

    async anmeldenSeite(req, rsp, url) {
        if (req.method !== 'POST')
            return ChatServer.html(
                rsp,
                seiten.anmelden(req, { weiter: ChatServer.sicher(url.searchParams.get('weiter')) }),
            );
        const f = ChatServer.formular(await ChatServer.koerper(req, 65536));
        const weiter = ChatServer.sicher(f.weiter);
        try {
            const b = await this.S.konten.anmelden(f.name, f.passwort, ChatServer.ip(req));
            const s = this.S.konten.sitzungNeu(b.id, String(req.headers['user-agent'] || ''));
            return ChatServer.weiter(rsp, weiter, { 'Set-Cookie': this.cookieSetzen(req, s.token, 60 * 86400) });
        } catch (e) {
            return ChatServer.html(
                rsp,
                seiten.anmelden(req, { weiter, fehler: e.message, name: f.name }),
                e.status === 429 ? 429 : 200,
            );
        }
    }

    async einrichten(req, rsp) {
        const t = seiten.TX[seiten.sprache(req)];
        if (this.S.konten.anzahl() > 0) return ChatServer.weiter(rsp, '/');
        if (!lokal(ChatServer.ip(req)) || req.headers['x-forwarded-for'])
            return ChatServer.html(rsp, seiten.konto(req, { titel: t.einrichten, text: t.nurLan, aus: true }), 403);
        if (req.method !== 'POST')
            return ChatServer.html(
                rsp,
                seiten.konto(req, { ziel: '/einrichten', titel: t.einrichten, text: t.einrichtenText }),
            );
        return this.kontoAnlegen(req, rsp, '/einrichten', t.einrichten, t.einrichtenText);
    }

    async einladung(req, rsp, code) {
        const t = seiten.TX[seiten.sprache(req)];
        const e = this.S.konten.einladung(code);
        if (!e)
            return ChatServer.html(rsp, seiten.konto(req, { titel: t.einladung, text: t.abgelaufen, aus: true }), 404);
        if (req.method !== 'POST')
            return ChatServer.html(
                rsp,
                seiten.konto(req, {
                    ziel: `/einladung/${code}`,
                    titel: t.einladung,
                    text: t.einladungText,
                    werte: { email: e.email },
                }),
            );
        return this.kontoAnlegen(req, rsp, `/einladung/${code}`, t.einladung, t.einladungText, code);
    }

    async kontoAnlegen(req, rsp, ziel, titel, text, code = '') {
        const t = seiten.TX[seiten.sprache(req)];
        const f = ChatServer.formular(await ChatServer.koerper(req, 65536));
        try {
            if (f.passwort !== f.passwort2) throw new ChatFehler(t.ungleich);
            const id = this.S.konten.anlegen({
                name: f.name,
                passwort: f.passwort,
                anzeige: f.anzeige,
                email: f.email,
                sprache: seiten.sprache(req),
            });
            if (code) this.S.konten.einladungEinloesen(code);
            const s = this.S.konten.sitzungNeu(id, String(req.headers['user-agent'] || ''));
            return ChatServer.weiter(rsp, '/', { 'Set-Cookie': this.cookieSetzen(req, s.token, 60 * 86400) });
        } catch (e) {
            return ChatServer.html(rsp, seiten.konto(req, { ziel, titel, text, fehler: e.message, werte: f }));
        }
    }

    /* ------------------------------------------------------------ Anmeldung für Programme (wie GLX Cloud /login/v2) */

    flowStart(req, rsp) {
        if (req.method !== 'POST') return ChatServer.json(rsp, { fehler: 'POST' }, 405);
        req.resume();
        const { token, code } = this.S.konten.flowNeu(String(req.headers['user-agent'] || 'Programm'));
        const b = ChatServer.herkunft(req) || this.S.basis();
        return ChatServer.json(rsp, {
            poll: { token, endpoint: `${b}/login/v2/poll` },
            login: `${b}/login/v2/flow/${code}`,
        });
    }

    async flowPoll(req, rsp) {
        const roh = await ChatServer.koerper(req, 65536);
        let token = '';
        try {
            token = JSON.parse(roh.toString('utf8')).token;
        } catch {
            token = ChatServer.formular(roh).token;
        }
        const r = this.S.konten.flowAbholen(token);
        if (!r) return ChatServer.json(rsp, [], 404);
        return ChatServer.json(rsp, { server: ChatServer.herkunft(req) || this.S.basis(), ...r });
    }

    async flowSeite(req, rsp, code, _url) {
        const f = this.S.konten.flowCode(code);
        const t = seiten.TX[seiten.sprache(req)];
        if (!f)
            return ChatServer.html(rsp, seiten.konto(req, { titel: t.zugriff, text: t.abgelaufen, aus: true }), 404);
        const w = this.wer(req);
        if (!w || w.art !== 'sitzung')
            return ChatServer.html(rsp, seiten.anmelden(req, { weiter: `/login/v2/flow/${code}` }));
        if (req.method === 'POST') {
            const fo = ChatServer.formular(await ChatServer.koerper(req, 65536));
            if (fo.csrf !== w.csrf)
                return ChatServer.html(
                    rsp,
                    seiten.zugriff(req, { code, geraet: f.geraet, name: w.benutzer.name, csrf: w.csrf }),
                    403,
                );
            this.S.konten.flowErlauben(code, w.benutzer.id);
            return ChatServer.html(rsp, seiten.zugriff(req, { fertig: true }));
        }
        return ChatServer.html(
            rsp,
            seiten.zugriff(req, { code, geraet: f.geraet, name: w.benutzer.name, csrf: w.csrf }),
        );
    }

    appPw(req, rsp, weg) {
        req.resume();
        const w = this.wer(req);
        if (!w) return ChatServer.json(rsp, { fehler: 'Anmeldung nötig' }, 401);
        const m = weg.match(/^\/api\/apppasswoerter\/(\d+)$/);
        if (req.method === 'DELETE' && m)
            return ChatServer.json(rsp, { ok: this.S.konten.appPasswortWeg(w.benutzer.id, parseInt(m[1], 10)) > 0 });
        return ChatServer.json(rsp, this.S.konten.appPasswoerter(w.benutzer.id));
    }

    /* ------------------------------------------------------------ Oberfläche */

    async uiApi(req, rsp, signal) {
        try {
            if (req.method !== 'POST') throw new ChatFehler('POST', 405);
            const w = this.wer(req);
            if (!w) throw new ChatFehler('Bitte anmelden. / Please sign in.', 401);
            if (w.art === 'sitzung' && String(req.headers['x-glx-csrf'] || '') !== w.csrf)
                throw new ChatFehler('Sitzung abgelaufen, bitte Seite neu laden.', 401);
            let e;
            try {
                e = JSON.parse((await ChatServer.koerper(req, 4 * 1048576)).toString('utf8'));
            } catch {
                throw new ChatFehler('Eingabe', 400);
            }
            if (!e || typeof e !== 'object') throw new ChatFehler('Eingabe', 400);
            const ui = new Ui(this.S, { uid: w.benutzer.id, rolle: w.benutzer.rolle }, signal);
            const d = await ui.ausfuehren(
                String(e.m || ''),
                e.p && typeof e.p === 'object' && !Array.isArray(e.p) ? e.p : {},
            );
            if (!rsp.writableEnded) ChatServer.json(rsp, { ok: true, d: d === undefined ? null : d });
        } catch (x) {
            const st = x instanceof ChatFehler ? x.status : 500;
            if (st === 500) this.log.warn(`Chat-Server Oberfläche: ${x.stack || x}`);
            if (!rsp.writableEnded)
                ChatServer.json(
                    rsp,
                    { ok: false, fehler: st === 500 ? 'Interner Fehler im Chat-Server.' : x.message, status: st },
                    st === 401 ? 401 : 200,
                );
        }
    }

    async hochladen(req, rsp) {
        try {
            if (req.method !== 'POST') throw new ChatFehler('POST', 405);
            const w = this.wer(req);
            if (!w) throw new ChatFehler('Bitte anmelden. / Please sign in.', 401);
            if (w.art === 'sitzung' && String(req.headers['x-glx-csrf'] || '') !== w.csrf)
                throw new ChatFehler('Sitzung abgelaufen, bitte Seite neu laden.', 401);
            const { dateien } = await this.multipart(req);
            const f = dateien.datei;
            if (!f) throw new ChatFehler('Hochladen fehlgeschlagen.', 400);
            const d = this.S.kern.dateiUebernehmen(f.tmp, f.name, f.mime, `u${w.benutzer.id}`);
            ChatServer.json(rsp, { ok: true, d: { ...d, url: `/datei/${d.id}` } });
        } catch (x) {
            const st = x instanceof ChatFehler ? x.status : 500;
            if (st === 500) this.log.warn(`Chat-Server hochladen: ${x.stack || x}`);
            ChatServer.json(
                rsp,
                { ok: false, fehler: st === 500 ? 'Interner Fehler im Chat-Server.' : x.message, status: st },
                st === 401 ? 401 : 200,
            );
        }
    }

    /** multipart/form-data: Felder + Dateien (in temporäre Dateien) */
    multipart(req) {
        return new Promise((res, rej) => {
            let Busboy;
            try {
                Busboy = require('busboy');
            } catch (e) {
                return rej(e);
            }
            let bb;
            try {
                bb = Busboy({
                    headers: req.headers,
                    limits: { fileSize: DATEI_GRENZE, files: 20, fields: 200, fieldSize: 25 * 1048576 },
                });
            } catch {
                return rej(new ChatFehler('Eingabe', 400));
            }
            const felder = {},
                dateien = {},
                offen = [];
            let zuGross = false;
            bb.on('field', (k, v) => {
                felder[k] = v;
            });
            bb.on('file', (k, strom, info) => {
                const tmp = path.join(os.tmpdir(), `glxchat-${hex(12)}`);
                const ziel = fs.createWriteStream(tmp, { mode: 0o600 });
                strom.on('limit', () => {
                    zuGross = true;
                });
                offen.push(new Promise(r => ziel.on('close', r)));
                strom.pipe(ziel);
                dateien[k] = { tmp, name: info.filename || k, mime: info.mimeType || '' };
            });
            bb.on('close', async () => {
                await Promise.all(offen);
                if (zuGross) {
                    for (const d of Object.values(dateien)) fs.rm(d.tmp, { force: true }, () => {});
                    return rej(new ChatFehler('Datei ist zu groß.', 413));
                }
                res({ felder, dateien });
            });
            bb.on('error', () => rej(new ChatFehler('Hochladen fehlgeschlagen.', 400)));
            req.pipe(bb);
        });
    }

    /* ------------------------------------------------------------ Bot-API */

    async botApi(req, rsp, rest, url, signal) {
        const kopf = {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-GLX-Programm',
        };
        if (req.method === 'OPTIONS') {
            rsp.writeHead(204, kopf);
            return rsp.end();
        }
        let dateien = {};
        try {
            const auth = String(req.headers.authorization || '');
            let key = '',
                methode = '',
                m;
            if ((m = rest.match(/^\/v1\/file\/([a-f0-9]{24})$/))) {
                key = (auth.match(/^Bot\s+(.+)$/i) || [])[1]?.trim() || url.searchParams.get('key') || '';
                const b = await this.S.bot.anmelden(key, req);
                if (!this.S.kern.dateiSichtbar(m[1], `b${b.id}`)) throw new ChatFehler('Not Found', 404);
                return this.S.kern.dateiAusliefern(req, rsp, m[1], true);
            }
            if ((m = rest.match(/^\/file\/bot([^/]+)\/([a-f0-9]{24})$/))) {
                const b = await this.S.bot.anmelden(decodeURIComponent(m[1]), req);
                if (!this.S.kern.dateiSichtbar(m[2], `b${b.id}`)) throw new ChatFehler('Not Found', 404);
                return this.S.kern.dateiAusliefern(req, rsp, m[2], true);
            }
            if ((m = rest.match(/^\/v1\/([A-Za-z]+)$/))) {
                methode = m[1];
                key = (auth.match(/^(?:Bot|Bearer)\s+(.+)$/i) || [])[1]?.trim() || '';
            } else if ((m = rest.match(/^\/(?:bot)?([0-9]+:[A-Za-z0-9_-]+)\/([A-Za-z]+)$/))) {
                key = m[1];
                methode = m[2];
            } else throw new ChatFehler('Not Found', 404);
            const b = await this.S.bot.anmelden(key, req);
            const p = Object.fromEntries(url.searchParams);
            delete p.key;
            const typ = String(req.headers['content-type'] || '');
            if (req.method === 'POST' || req.method === 'PUT') {
                if (typ.includes('multipart/form-data')) {
                    const r = await this.multipart(req);
                    Object.assign(p, r.felder);
                    dateien = r.dateien;
                } else {
                    const roh = await ChatServer.koerper(req, 30 * 1048576);
                    if (typ.includes('application/json')) {
                        try {
                            const jj = JSON.parse(roh.toString('utf8') || '{}');
                            if (jj && typeof jj === 'object') Object.assign(p, jj);
                        } catch {
                            throw new ChatFehler('Bad Request: invalid JSON', 400);
                        }
                    } else Object.assign(p, ChatServer.formular(roh));
                }
            } else req.resume();
            for (const [k, v] of Object.entries(p))
                if (typeof v === 'string' && v !== '' && (v[0] === '{' || v[0] === '[')) {
                    try {
                        const jj = JSON.parse(v);
                        if (jj && typeof jj === 'object') p[k] = jj;
                    } catch {
                        /* Text bleibt */
                    }
                }
            const api = new BotApi(this.S, b, dateien, signal);
            const r = await api.ausfuehren(methode, p);
            if (!rsp.writableEnded) {
                rsp.writeHead(200, kopf);
                rsp.end(j({ ok: true, result: r === undefined ? true : r }));
            }
        } catch (x) {
            const st = x instanceof ChatFehler ? x.status : 500;
            if (st === 500) this.log.warn(`Chat-Server Bot-API: ${x.stack || x}`);
            if (!rsp.writableEnded) {
                rsp.writeHead(st, kopf);
                rsp.end(j({ ok: false, error_code: st, description: st === 500 ? 'Internal error' : x.message }));
            }
        } finally {
            for (const d of Object.values(dateien)) fs.rm(d.tmp, { force: true }, () => {});
        }
    }

    /* ------------------------------------------------------------ für den Adapter selbst */

    /** Bots für die Auswahl im Admin (alle, mit Besitzer) */
    botsListe() {
        return this.db.alle(
            'SELECT b.id, b.name, b.username, u.name AS besitzer FROM bots b LEFT JOIN benutzer u ON u.id=b.besitzer ORDER BY b.name COLLATE NOCASE',
        );
    }
    /** Schlüssel eines Bots (vorhandenen lesen, sonst neu) */
    botSchluessel(id) {
        const b = this.db.eins('SELECT * FROM bots WHERE id=?', [id]);
        if (!b) throw new Error('Diesen Bot gibt es nicht mehr.');
        let neu = false;
        let k = this.S.bot.schluesselLesen(b);
        if (!k) {
            k = this.S.bot.neuerSchluessel(b.id);
            neu = true;
        }
        return { key: k, bot: b, neu };
    }
    /** Neuer Bot, Besitzer = Verwalter */
    botNeu(name) {
        const v = this.db.eins("SELECT id FROM benutzer WHERE rolle='verwalter' AND aktiv=1 ORDER BY id LIMIT 1");
        if (!v)
            throw new Error(
                'Im Chat gibt es noch kein Konto. Öffne zuerst den Chat im Browser und lege das erste Konto an.',
            );
        const n = String(name || '').trim() || 'ioBroker';
        const basis =
            n
                .toLowerCase()
                .normalize('NFKD')
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_+|_+$/g, '')
                .replace(/_?bot$/, '')
                .slice(0, 20) || 'iobroker';
        let fehler;
        for (let i = 0; i < 4; i++) {
            try {
                const r = this.S.bot.anlegen(
                    v.id,
                    n,
                    `${basis.length < 3 ? `iob_${basis}` : basis}${i ? `_${hex(2)}` : ''}_bot`,
                    'ioBroker',
                );
                this.S.kern.privat(`u${v.id}`, `b${r.id}`);
                this.db.tu('UPDATE bots SET erlaubt=? WHERE id=?', [j([]), r.id]);
                return { key: r.schluessel, bot: this.db.eins('SELECT * FROM bots WHERE id=?', [r.id]), neu: true };
            } catch (e) {
                fehler = e;
            }
        }
        throw fehler;
    }
    /** Prüfung "von außen erreichbar": Zufallswert, den nur dieser Server kennt */
    pruefWert() {
        const n = hex(16);
        this.pruefNonce.set(n, Date.now());
        timer.timeout(() => this.pruefNonce.delete(n), 60000);
        return n;
    }
}

module.exports = { ChatServer, lokal };
