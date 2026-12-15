'use strict';
const timer = require('../timer');
/**
 * GLX Chat Server – Bots und Bot-API (Methodennamen und Felder wie Telegram, dazu das GLX-Menü auf dem Server).
 * Nachbau von lib/Bot.php. Adresse: POST <server>/api/bot/v1/<methode> (Kopf "Authorization: Bot <schluessel>")
 * oder Telegram-Form <server>/api/bot/bot<schluessel>/<methode>; dieselben Wege auch unter /m/chat/… wie in der Cloud.
 * © 2026 GLX Tools – glx-tools.de
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ChatFehler, jetzt, j, jl, mbs, hex, zufall } = require('./db');
const { BOT_ID, DATEI_GRENZE } = require('./kern');
const { t: CS } = require('./texte');

const warte = ms => new Promise(r => timer.timeout(r, ms));
const OFFLINE_NACH = 90;

class Bot {
    constructor(S) {
        this.S = S;
        this.db = S.db;
    }

    /* ------------------------------------------------------------ Verwaltung */

    instanz() {
        let i = this.db.wert('instanz');
        if (!i) {
            i = hex(16);
            this.db.setzeWert('instanz', i);
        }
        return i;
    }
    schluesselHash(k) {
        return crypto.createHmac('sha256', `glx-chat-bot|${this.instanz()}`).update(String(k)).digest('hex');
    }

    anlegen(besitzer, name, username, beschreibung = '', sprache = 'de') {
        name = mbs(String(name || '').trim(), 64).trim();
        username = String(username || '')
            .trim()
            .replace(/^@+/, '')
            .trim()
            .toLowerCase();
        // 0.1.6: Leerzeichen/Bindestriche zu _, Umlaute umschreiben, statt nur zu meckern
        username = username.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
        username = username
            .replace(/[\s\-.]+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_+|_+$/g, '');
        if (name === '') throw new ChatFehler(CS('name_fehlt', sprache));
        if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(username) || !/[a-z]/.test(username))
            throw new ChatFehler(CS('bot_username', sprache));
        if (!username.endsWith('bot')) username += '_bot';
        if (
            this.db.feld('SELECT 1 FROM bots WHERE username=?', [username]) ||
            this.db.feld('SELECT 1 FROM benutzer WHERE name=? COLLATE NOCASE', [username])
        )
            throw new ChatFehler(CS('bot_vergeben', sprache));
        this.db.tu('INSERT INTO bots(name,username,beschreibung,besitzer,hash,anfang,erstellt) VALUES(?,?,?,?,?,?,?)', [
            name,
            username,
            mbs(beschreibung, 500),
            besitzer,
            `neu${hex(8)}`,
            '',
            jetzt(),
        ]);
        const id = this.db.neueId();
        const k = this.neuerSchluessel(id);
        return { id, schluessel: k };
    }

    /** Neuer Schlüssel (alter wird ungültig). Form wie Telegram: <nummer>:<geheim> */
    neuerSchluessel(id) {
        const k = `${BOT_ID + id}:${crypto.randomBytes(27).toString('base64url')}`;
        this.db.tu('UPDATE bots SET hash=?, anfang=?, geheim=? WHERE id=?', [
            this.schluesselHash(k),
            `${k.slice(0, k.indexOf(':') + 5)}…`,
            this.versiegeln(k),
            id,
        ]);
        return k;
    }

    /** Schlüssel für den Besitzer wieder lesbar machen (verschlüsselt mit eigenem Geheimnis im Datenordner) */
    tresorSchluessel() {
        const f = path.join(this.db.ordner, 'bot-tresor.key');
        let k = null;
        try {
            k = fs.readFileSync(f);
        } catch {
            /* neu */
        }
        if (!k || k.length !== 32) {
            k = crypto.randomBytes(32);
            fs.writeFileSync(f, k, { mode: 0o600 });
        }
        return k;
    }
    versiegeln(k) {
        const n = crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', this.tresorSchluessel(), n);
        const roh = Buffer.concat([c.update(k, 'utf8'), c.final()]);
        return Buffer.concat([n, c.getAuthTag(), roh]).toString('base64');
    }
    schluesselLesen(b) {
        try {
            const roh = Buffer.from(String(b.geheim || ''), 'base64');
            if (roh.length <= 28) return null;
            const d = crypto.createDecipheriv('aes-256-gcm', this.tresorSchluessel(), roh.subarray(0, 12));
            d.setAuthTag(roh.subarray(12, 28));
            const k = Buffer.concat([d.update(roh.subarray(28)), d.final()]).toString('utf8');
            return this.schluesselHash(k) === b.hash ? k : null;
        } catch {
            return null;
        }
    }

    erlaubt(bot, benutzer) {
        const b = this.db.eins('SELECT besitzer, erlaubt, aktiv FROM bots WHERE id=?', [bot]);
        if (!b || !b.aktiv) return false;
        if (b.besitzer === Number(benutzer)) return true;
        const e = jl(b.erlaubt, 'alle');
        if (e === 'alle') return true;
        const p = this.S.kern.person(`u${benutzer}`);
        for (const x of [].concat(e))
            if (String(x).toLowerCase() === String(p.username).toLowerCase() || String(x) === String(benutzer))
                return true;
        return false;
    }

    fuerUi(b) {
        return {
            id: b.id,
            name: b.name,
            username: b.username,
            beschreibung: b.beschreibung,
            anfang: b.anfang,
            erlaubt: jl(b.erlaubt, 'alle'),
            befehle: jl(b.befehle, []),
            aktiv: !!b.aktiv,
            zuletzt: b.zuletzt,
            online: b.zuletzt >= jetzt() - OFFLINE_NACH,
            bild: b.bild !== '' ? `${this.S.pfad}/datei/${b.bild}` : '',
            besitzer: b.besitzer,
            t: `b${b.id}`,
            tid: BOT_ID + b.id,
            kopierbar: (b.geheim || '') !== '',
        };
    }

    /* ------------------------------------------------------------ Zustellung an Bots */

    update(bot, u) {
        this.db.tu('INSERT INTO updates(bot,daten,datum) VALUES(?,?,?)', [bot, j(u), jetzt()]);
        if (zufall(0, 100) === 0) this.db.tu('DELETE FROM updates WHERE datum<?', [jetzt() - 86400]);
        this.db.emit('update', bot);
    }

    nachrichtAnBot(bot, chat, n, bearbeitet = false) {
        if (chat.art === 'bot' && String(n.von).startsWith('u')) {
            // Menü auf dem Server: Startwörter und Menü-Buttons erledigt der Server, der Bot bekommt nur Aktionen
            if (this.S.menue.eingabe(bot, parseInt(n.von.slice(1), 10), chat.id, n, bearbeitet)) return;
        }
        const art =
            chat.art === 'kanal'
                ? bearbeitet
                    ? 'edited_channel_post'
                    : 'channel_post'
                : bearbeitet
                  ? 'edited_message'
                  : 'message';
        this.update(bot, { [art]: this.tgNachricht(n, bot, chat) });
        // Niemand holt die Nachricht ab: sofort sagen, statt still zu warten
        if (chat.art === 'bot' && String(n.von).startsWith('u') && !bearbeitet && !this.istOnline(bot))
            this.S.kern.senden(chat.id, 'sys', {
                art: 'system',
                daten: { was: 'bot_offline', bot: `b${bot}` },
                nur: n.von,
            });
    }

    /** Nachricht in Telegram-Form */
    tgNachricht(n, bot, chat = null, tiefe = 0) {
        const K = this.S.kern;
        chat = chat || K.chat(n.chat);
        const m = { message_id: n.id, date: n.datum, chat: K.chatFuerBot(chat, bot) };
        if (n.von !== 'sys') {
            const p = K.person(n.von);
            m.from = { id: p.id, is_bot: p.bot, first_name: p.name, username: p.username, language_code: p.sprache };
        }
        if (n.bearbeitet) m.edit_date = n.bearbeitet;
        if (n.thema) m.message_thread_id = n.thema;
        if (n.gruppe !== '') m.media_group_id = n.gruppe;
        const w = jl(n.weiter, null);
        if (w) m.forward_origin = { type: 'user', date: Number(w.datum) || 0, sender_user_name: String(w.name || '') };
        let a;
        if (n.antwort && tiefe === 0 && (a = K.nachricht(n.antwort)))
            m.reply_to_message = this.tgNachricht(a, bot, chat, 1);
        const text = String(n.text);
        const anh = jl(n.anhaenge, []);
        const d = jl(n.daten, {});
        const feld = x => ({
            file_id: x.id,
            file_unique_id: x.id,
            file_name: x.name,
            mime_type: x.mime,
            file_size: x.groesse,
        });
        switch (n.art) {
            case 'foto': {
                const x = anh[0];
                if (x)
                    m.photo = [
                        {
                            file_id: x.id,
                            file_unique_id: x.id,
                            width: x.breite || 0,
                            height: x.hoehe || 0,
                            file_size: x.groesse,
                        },
                    ];
                break;
            }
            case 'video':
            case 'audio':
            case 'animation':
            case 'sticker':
                if (anh.length) m[n.art] = { ...feld(anh[0]), duration: Number(d.dauer) || 0 };
                break;
            case 'sprache':
                if (anh.length) m.voice = { ...feld(anh[0]), duration: Number(d.dauer) || 0 };
                break;
            case 'datei':
                if (anh.length) m.document = feld(anh[0]);
                break;
            case 'ort':
                m.location = {
                    latitude: Number(d.lat) || 0,
                    longitude: Number(d.lon) || 0,
                    ...(d.live !== undefined ? { live_period: Number(d.live) || 0 } : {}),
                };
                if (d.titel) m.venue = { location: m.location, title: d.titel, address: String(d.adresse || '') };
                break;
            case 'kontakt':
                m.contact = {
                    phone_number: String(d.telefon || ''),
                    first_name: String(d.vorname || ''),
                    last_name: String(d.nachname || ''),
                };
                break;
            case 'umfrage': {
                const opt = [].concat(d.optionen || []).map((o, i) => ({
                    text: String(o),
                    voter_count:
                        this.db.feld('SELECT COUNT(*) FROM stimmen WHERE nachricht=? AND option=?', [n.id, i]) || 0,
                }));
                m.poll = {
                    id: String(n.id),
                    question: String(d.frage || ''),
                    options: opt,
                    is_closed: !!d.zu,
                    is_anonymous: !!d.anonym,
                    allows_multiple_answers: !!d.mehrere,
                };
                break;
            }
        }
        if (['foto', 'video', 'audio', 'sprache', 'datei', 'animation'].includes(n.art)) {
            if (text !== '') m.caption = text;
        } else if (text !== '') {
            m.text = text;
            if (text[0] === '/')
                m.entities = [{ type: 'bot_command', offset: 0, length: Buffer.byteLength(text.split(/[ \n]/)[0]) }];
        }
        const mk = jl(n.markup, null);
        if (mk && mk.inline_keyboard && mk.inline_keyboard.length)
            m.reply_markup = { inline_keyboard: mk.inline_keyboard };
        return m;
    }

    /** Schlüssel prüfen → Bot-Zeile */
    async anmelden(key, req = null) {
        if (!key) throw new ChatFehler('Unauthorized: Bot-Schlüssel fehlt', 401);
        const b = this.db.eins('SELECT * FROM bots WHERE hash=?', [this.schluesselHash(key)]);
        if (!b || !b.aktiv) {
            await warte(300);
            throw new ChatFehler('Unauthorized: Bot-Schlüssel ungültig', 401);
        }
        b.programm = Bot.programmName(req);
        this.lebenszeichen(b.id, b.programm, true);
        b.zuletzt = jetzt();
        return b;
    }

    /* ---------------- Online/Offline der Programme hinter dem Bot */

    /** Name des Programms (Kopfzeile X-GLX-Programm, sonst aus dem User-Agent, sonst „Programm“) */
    static programmName(req) {
        let p = String(req?.headers?.['x-glx-programm'] || '').trim();
        if (!p) {
            const ua = String(req?.headers?.['user-agent'] || '');
            p = /node-red/i.test(ua) ? 'Node-RED' : /iobroker/i.test(ua) ? 'ioBroker' : 'Programm';
        }
        return mbs(p.replace(/[^\p{L}\p{N} ._-]/gu, ''), 30) || 'Programm';
    }

    lebenszeichen(bot, prog = 'Programm', sofort = false) {
        const t = jetzt(),
            k = `${bot}|${prog}`;
        this.gemeldet ??= new Map();
        if (!sofort && (this.gemeldet.get(k) || 0) > t - 20) return;
        this.gemeldet.set(k, t);
        this.db.tu('UPDATE bots SET zuletzt=? WHERE id=? AND zuletzt<?', [t, bot, t - 20]);
        const r = this.db.eins('SELECT zuletzt, offline FROM botprogramme WHERE bot=? AND programm=?', [bot, prog]);
        if (!r) {
            this.db.tu('INSERT OR IGNORE INTO botprogramme(bot,programm,zuletzt) VALUES(?,?,?)', [bot, prog, t]);
            return;
        }
        if (r.zuletzt < t - 20 || r.offline)
            this.db.tu('UPDATE botprogramme SET zuletzt=?, offline=0 WHERE bot=? AND programm=?', [t, bot, prog]);
        if (r.offline) this.zustandMelden(bot, prog, true, r.zuletzt);
    }

    /** Programme, die sich nicht mehr melden, als offline eintragen und im Bot-Chat zeigen */
    wache() {
        for (const r of this.db.alle(
            'SELECT bot, programm, zuletzt FROM botprogramme WHERE offline=0 AND zuletzt<? LIMIT 20',
            [jetzt() - OFFLINE_NACH],
        )) {
            if (
                !this.db.tu('UPDATE botprogramme SET offline=1 WHERE bot=? AND programm=? AND offline=0', [
                    r.bot,
                    r.programm,
                ])
            )
                continue;
            this.zustandMelden(r.bot, r.programm, false, r.zuletzt);
        }
        if (Math.random() < 0.002) this.db.tu('DELETE FROM botprogramme WHERE zuletzt<?', [jetzt() - 14 * 86400]);
    }

    zustandMelden(bot, prog, online, seit) {
        for (const c of this.db.alle(
            "SELECT c.id FROM chats c JOIN mitglieder m ON m.chat=c.id WHERE c.art='bot' AND m.t=?",
            [`b${bot}`],
        ))
            this.S.kern.senden(c.id, 'sys', {
                art: 'system',
                daten: {
                    was: online ? 'bot_programm_da' : 'bot_programm_weg',
                    bot: `b${bot}`,
                    programm: prog,
                    seit: online ? jetzt() : seit,
                },
            });
    }

    programme(bot) {
        const g = jetzt() - OFFLINE_NACH;
        return this.db
            .alle('SELECT programm, zuletzt FROM botprogramme WHERE bot=? AND zuletzt>? ORDER BY programm', [
                bot,
                jetzt() - 14 * 86400,
            ])
            .map(r => ({ name: r.programm, online: r.zuletzt >= g, zuletzt: r.zuletzt }));
    }

    istOnline(bot) {
        return (this.db.eins('SELECT zuletzt FROM bots WHERE id=?', [bot])?.zuletzt || 0) >= jetzt() - OFFLINE_NACH;
    }
}

/* ======================================================================= Bot-API */

const MEDIEN = {
    sendPhoto: ['photo', 'foto'],
    sendDocument: ['document', 'datei'],
    sendVideo: ['video', 'video'],
    sendAudio: ['audio', 'audio'],
    sendVoice: ['voice', 'sprache'],
    sendAnimation: ['animation', 'animation'],
    sendSticker: ['sticker', 'sticker'],
    sendVideoNote: ['video_note', 'video'],
};

class BotApi {
    /** b = Bot-Zeile, dateien = { feld: { tmp, name, mime } } aus multipart */
    constructor(S, b, dateien = {}, signal = null) {
        this.S = S;
        this.db = S.db;
        this.K = S.kern;
        this.B = S.bot;
        this.b = b;
        this.dateien = dateien;
        this.signal = signal;
    }
    bot() {
        return this.b.id;
    }
    ich() {
        return `b${this.b.id}`;
    }
    static s(p, k, std = '') {
        const v = p[k] ?? std;
        return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : std;
    }
    static b(p, k) {
        const v = p[k] ?? false;
        return v === true || v === 1 || v === '1' || v === 'true';
    }

    async ausfuehren(m, p) {
        const s = BotApi.s,
            K = this.K,
            db = this.db;
        this.K.geplanteFaellig();
        if (MEDIEN[m]) return this.medien(m, p);
        switch (m) {
            case 'getMe': {
                const b = this.b;
                return {
                    id: BOT_ID + b.id,
                    is_bot: true,
                    first_name: b.name,
                    username: b.username,
                    can_join_groups: true,
                    can_read_all_group_messages: true,
                    supports_inline_queries: false,
                    trusted: true,
                    websocket: false,
                    glx_menu: true,
                    cloud_version: '',
                    chat_version: this.S.version,
                    glx_server: 'iobroker',
                };
            }
            case 'logOut':
            case 'close':
            case 'deleteWebhook':
                return true;
            case 'getWebhookInfo':
                return {
                    url: '',
                    has_custom_certificate: false,
                    pending_update_count: db.feld('SELECT COUNT(*) FROM updates WHERE bot=?', [this.bot()]) || 0,
                };
            case 'setWebhook':
                throw new ChatFehler('Webhook gibt es bei GLX Chat nicht, bitte getUpdates nutzen', 400);
            case 'getUpdates':
                return this.getUpdates(p);
            case 'sendMessage': {
                const text = s(p, 'text');
                if (text.trim() === '') throw new ChatFehler('Bad Request: message text is empty', 400);
                return this.senden(p, { art: 'text', text });
            }
            case 'sendMediaGroup':
                return this.mediaGroup(p);
            case 'sendLocation':
                return this.senden(p, {
                    art: 'ort',
                    daten: {
                        lat: Number(s(p, 'latitude')) || 0,
                        lon: Number(s(p, 'longitude')) || 0,
                        ...(p.live_period !== undefined ? { live: Number(p.live_period) || 0 } : {}),
                    },
                });
            case 'sendVenue':
                return this.senden(p, {
                    art: 'ort',
                    daten: {
                        lat: Number(s(p, 'latitude')) || 0,
                        lon: Number(s(p, 'longitude')) || 0,
                        titel: s(p, 'title'),
                        adresse: s(p, 'address'),
                    },
                });
            case 'sendContact':
                return this.senden(p, {
                    art: 'kontakt',
                    daten: { telefon: s(p, 'phone_number'), vorname: s(p, 'first_name'), nachname: s(p, 'last_name') },
                });
            case 'sendPoll': {
                const o = (Array.isArray(p.options) ? p.options : []).map(x =>
                    x && typeof x === 'object' ? String(x.text ?? '') : String(x),
                );
                if (o.length < 2) throw new ChatFehler('Bad Request: poll must have at least 2 options', 400);
                const an = p.is_anonymous ?? true;
                return this.senden(p, {
                    art: 'umfrage',
                    daten: {
                        frage: s(p, 'question'),
                        optionen: o.slice(0, 12),
                        anonym: an !== false && an !== 'false',
                        mehrere: BotApi.b(p, 'allows_multiple_answers'),
                    },
                });
            }
            case 'sendDice': {
                const w = ['🎲', '🎯', '🏀', '⚽', '🎳', '🎰'];
                return this.senden(p, {
                    art: 'text',
                    text: `${w[Math.max(0, w.indexOf(s(p, 'emoji', '🎲')))]} ${1 + Math.floor(Math.random() * 6)}`,
                });
            }
            case 'sendChatAction': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                db.tu(
                    'INSERT INTO tippen(chat,t,aktion,bis) VALUES(?,?,?,?) ON CONFLICT(chat,t) DO UPDATE SET aktion=excluded.aktion, bis=excluded.bis',
                    [c, this.ich(), s(p, 'action', 'typing'), jetzt() + 6],
                );
                db.takt(c, 'tippen', {
                    wer: this.ich(),
                    name: K.person(this.ich()).name,
                    aktion: s(p, 'action', 'typing'),
                });
                return true;
            }
            case 'forwardMessage':
            case 'copyMessage': {
                const von = K.chatVonBot(this.bot(), p.from_chat_id ?? '');
                const n = this.meine(von, Number(s(p, 'message_id')) || 0, false);
                const f = {
                    art: n.art,
                    text: m === 'copyMessage' && p.caption !== undefined ? s(p, 'caption') : n.text,
                    format: n.format,
                    anhaenge: jl(n.anhaenge, []),
                    daten: jl(n.daten, {}),
                };
                if (m === 'forwardMessage') f.weiter = { von: n.von, name: K.person(n.von).name, datum: n.datum };
                const r = this.senden(p, f);
                return m === 'copyMessage' ? { message_id: r.message_id } : r;
            }
            case 'editMessageText':
            case 'editMessageCaption': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                const set = { text: s(p, m === 'editMessageText' ? 'text' : 'caption'), bearbeitet: jetzt() };
                if (p.parse_mode !== undefined) set.format = BotApi.format(s(p, 'parse_mode'));
                if (Object.prototype.hasOwnProperty.call(p, 'reply_markup'))
                    set.markup = BotApi.markupInline(p.reply_markup);
                return this.aendern(n, set);
            }
            case 'editMessageReplyMarkup': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                return this.aendern(n, { markup: BotApi.markupInline(p.reply_markup ?? null) });
            }
            case 'editMessageMedia': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                const media = p.media && typeof p.media === 'object' ? p.media : {};
                const a = await this.dateiHolen(media.media ?? '', 'datei');
                const art =
                    { photo: 'foto', video: 'video', audio: 'audio', document: 'datei', animation: 'animation' }[
                        String(media.type || 'photo')
                    ] || K.artAus(a.mime);
                const set = { art, anhaenge: j([a]), text: String(media.caption ?? ''), bearbeitet: jetzt() };
                if (Object.prototype.hasOwnProperty.call(p, 'reply_markup'))
                    set.markup = BotApi.markupInline(p.reply_markup);
                return this.aendern(n, set);
            }
            case 'editMessageLiveLocation': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                const d = jl(n.daten, {});
                d.lat = Number(s(p, 'latitude')) || 0;
                d.lon = Number(s(p, 'longitude')) || 0;
                return this.aendern(n, { daten: j(d), bearbeitet: jetzt() });
            }
            case 'stopMessageLiveLocation': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                const d = jl(n.daten, {});
                delete d.live;
                return this.aendern(n, { daten: j(d) });
            }
            case 'stopPoll': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0);
                const d = jl(n.daten, {});
                d.zu = true;
                return this.aendern(n, { daten: j(d) }).poll ?? true;
            }
            case 'deleteMessage':
            case 'deleteMessages': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const ids =
                    m === 'deleteMessages'
                        ? [].concat(p.message_ids || []).map(Number)
                        : [Number(s(p, 'message_id')) || 0];
                for (const id of ids) {
                    const n = K.nachricht(id);
                    if (!n || n.chat !== c) {
                        if (m === 'deleteMessage')
                            throw new ChatFehler('Bad Request: message to delete not found', 400);
                        continue;
                    }
                    const mg = K.mitglied(c, this.ich());
                    if (
                        n.von !== this.ich() &&
                        !(K.chat(c).art === 'bot' || ['besitzer', 'admin'].includes(mg?.rolle || ''))
                    )
                        throw new ChatFehler("Bad Request: message can't be deleted", 400);
                    db.tu("UPDATE nachrichten SET geloescht=?, text='', anhaenge='', markup='', daten='' WHERE id=?", [
                        jetzt(),
                        id,
                    ]);
                    db.takt(c, 'aendern', { id });
                }
                return true;
            }
            case 'pinChatMessage': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                this.meine(c, Number(s(p, 'message_id')) || 0, false);
                db.tu('INSERT OR IGNORE INTO angeheftet(chat,nachricht,datum) VALUES(?,?,?)', [
                    c,
                    Number(s(p, 'message_id')) || 0,
                    jetzt(),
                ]);
                db.takt(c, 'chat');
                return true;
            }
            case 'unpinChatMessage':
            case 'unpinAllChatMessages': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                if (m === 'unpinAllChatMessages' || p.message_id === undefined)
                    db.tu('DELETE FROM angeheftet WHERE chat=?', [c]);
                else db.tu('DELETE FROM angeheftet WHERE chat=? AND nachricht=?', [c, Number(s(p, 'message_id')) || 0]);
                db.takt(c, 'chat');
                return true;
            }
            case 'setMessageReaction': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const n = this.meine(c, Number(s(p, 'message_id')) || 0, false);
                db.tu('DELETE FROM reaktionen WHERE nachricht=? AND t=?', [n.id, this.ich()]);
                for (const r of [].concat(p.reaction || [])) {
                    const e = r && typeof r === 'object' ? String(r.emoji || '') : String(r);
                    if (e !== '')
                        db.tu('INSERT OR IGNORE INTO reaktionen(nachricht,t,emoji,datum) VALUES(?,?,?,?)', [
                            n.id,
                            this.ich(),
                            mbs(e, 8),
                            jetzt(),
                        ]);
                }
                db.takt(c, 'aendern', { id: n.id });
                return true;
            }
            case 'answerCallbackQuery': {
                const id = s(p, 'callback_query_id');
                const a = db.eins('SELECT * FROM menueaktionen WHERE id=? AND bot=?', [id, this.bot()]);
                if (!a) throw new ChatFehler('Bad Request: query is too old or query ID is invalid', 400);
                db.tu('UPDATE menueaktionen SET erledigt=1 WHERE id=?', [id]);
                const text = s(p, 'text');
                if (text !== '' || p.url !== undefined)
                    db.takt(
                        a.chat,
                        'hinweis',
                        { text, fenster: BotApi.b(p, 'show_alert'), url: s(p, 'url') },
                        `u${a.benutzer}`,
                    );
                return true;
            }
            case 'getFile': {
                const id = s(p, 'file_id');
                const d = /^[a-f0-9]{24}$/.test(id) ? K.datei(id) : null;
                if (!d || !K.dateiSichtbar(id, this.ich())) throw new ChatFehler('Bad Request: invalid file_id', 400);
                return {
                    file_id: id,
                    file_unique_id: id,
                    file_size: d.groesse,
                    file_path: id,
                    file_name: d.name,
                    mime_type: d.mime,
                };
            }
            case 'getChat': {
                const c = K.chat(K.chatVonBot(this.bot(), p.chat_id ?? ''));
                const r = K.chatFuerBot(c, this.bot());
                if (c.art !== 'bot') r.description = c.beschreibung;
                const pin = db.feld('SELECT nachricht FROM angeheftet WHERE chat=? ORDER BY datum DESC LIMIT 1', [
                    c.id,
                ]);
                let n;
                if (pin && (n = K.nachricht(pin))) r.pinned_message = this.B.tgNachricht(n, this.bot(), c);
                return r;
            }
            case 'getChats':
            case 'getUsers': {
                const out = db
                    .alle('SELECT c.* FROM chats c JOIN mitglieder m ON m.chat=c.id AND m.t=? ORDER BY c.letzte DESC', [
                        this.ich(),
                    ])
                    .map(c => K.chatFuerBot(c, this.bot()));
                if (m === 'getChats')
                    for (const u of K.benutzerListe()) {
                        if (!this.B.erlaubt(this.bot(), u.id)) continue;
                        if (!out.some(o => o.id === u.id))
                            out.push({
                                id: u.id,
                                type: 'private',
                                first_name: u.name,
                                username: u.username,
                                glx_no_chat_yet: true,
                            });
                    }
                return m === 'getUsers' ? out.filter(c => c.type === 'private') : out;
            }
            case 'getChatMembers':
            case 'getChatAdministrators':
            case 'getChatMemberCount':
            case 'getChatMember': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const liste = [];
                for (const mg of K.mitglieder(c)) {
                    const pp = K.person(mg.t);
                    if (m === 'getChatAdministrators' && !['besitzer', 'admin'].includes(mg.rolle)) continue;
                    if (m === 'getChatMember' && String(pp.id) !== s(p, 'user_id')) continue;
                    liste.push({
                        status: { besitzer: 'creator', admin: 'administrator' }[mg.rolle] || 'member',
                        user: { id: pp.id, is_bot: pp.bot, first_name: pp.name, username: pp.username },
                    });
                }
                if (m === 'getChatMemberCount') return liste.length;
                if (m === 'getChatMember') {
                    if (!liste.length) throw new ChatFehler('Bad Request: user not found', 400);
                    return liste[0];
                }
                return m === 'getChatMembers' ? liste.map(x => x.user) : liste;
            }
            case 'setChatTitle':
            case 'setChatDescription': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                const mg = K.mitglied(c, this.ich());
                if (!['besitzer', 'admin'].includes(mg?.rolle || ''))
                    throw new ChatFehler('Bad Request: not enough rights', 400);
                db.tu(
                    m === 'setChatTitle'
                        ? 'UPDATE chats SET titel=? WHERE id=?'
                        : 'UPDATE chats SET beschreibung=? WHERE id=?',
                    [mbs(s(p, m === 'setChatTitle' ? 'title' : 'description'), 2000), c],
                );
                db.takt(c, 'chat');
                return true;
            }
            case 'leaveChat': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                db.tu('DELETE FROM mitglieder WHERE chat=? AND t=?', [c, this.ich()]);
                K.system(c, 'verlassen', { wer: this.ich() });
                return true;
            }
            case 'setMyCommands': {
                const b = []
                    .concat(p.commands || [])
                    .map(x => ({
                        command: String(x?.command ?? '')
                            .replace(/^\/+/, '')
                            .toLowerCase(),
                        description: String(x?.description ?? ''),
                    }))
                    .filter(x => x.command !== '');
                db.tu('UPDATE bots SET befehle=? WHERE id=?', [j(b.slice(0, 100)), this.bot()]);
                return true;
            }
            case 'getMyCommands':
                return jl(String(db.feld('SELECT befehle FROM bots WHERE id=?', [this.bot()]) ?? ''), []);
            case 'deleteMyCommands':
                db.tu("UPDATE bots SET befehle='[]' WHERE id=?", [this.bot()]);
                return true;
            case 'setMyName':
                db.tu('UPDATE bots SET name=? WHERE id=?', [mbs(s(p, 'name') || this.b.name, 64), this.bot()]);
                return true;
            case 'setMyDescription':
            case 'setMyShortDescription':
                db.tu('UPDATE bots SET beschreibung=? WHERE id=?', [
                    mbs(s(p, 'description', s(p, 'short_description')), 500),
                    this.bot(),
                ]);
                return true;
            case 'getMyName':
                return { name: this.b.name };
            case 'getMyDescription':
                return { description: this.b.beschreibung };
            // ----- GLX: Menü auf dem Server
            case 'setChatMenu':
                return this.S.menue.setzen(this.bot(), p);
            case 'getChatMenu':
                return this.S.menue.holen(this.bot(), p);
            case 'deleteChatMenu':
                return this.S.menue.loeschen(this.bot(), p);
            case 'openChatMenu':
                return this.S.menue.oeffnen(this.bot(), p);
            case 'closeChatMenu':
                return this.S.menue.schliessen(this.bot(), p);
            case 'setMenuValues':
            case 'updateMenuValues':
                return this.S.menue.werte(this.bot(), p);
            case 'answerMenuAction':
                return this.S.menue.antwort(this.bot(), p);
            case 'clearChat': {
                const c = K.chatVonBot(this.bot(), p.chat_id ?? '');
                if (K.chat(c).art !== 'bot')
                    throw new ChatFehler('Bad Request: clearChat only works in private bot chats', 400);
                const max = db.feld('SELECT MAX(id) FROM nachrichten WHERE chat=?', [c]) || 0;
                for (const mg of K.mitglieder(c))
                    if (mg.t[0] === 'u') db.tu('UPDATE mitglieder SET geleert=? WHERE chat=? AND t=?', [max, c, mg.t]);
                db.takt(c, 'chat');
                return true;
            }
        }
        throw new ChatFehler(`Not Found: method ${m} not found`, 404);
    }

    /* ----- Empfang (lange Abfrage, wacht sofort auf, wenn ein Update kommt) */

    async getUpdates(p) {
        const bot = this.bot(),
            db = this.db;
        const offset = Number(p.offset) || 0;
        if (offset > 0) db.tu('DELETE FROM updates WHERE bot=? AND id<?', [bot, offset]);
        const grenze = Math.max(1, Math.min(100, Number(p.limit) || 100));
        const wartenS = Math.max(0, Math.min(50, Number(p.timeout) || 0));
        const ende = Date.now() + wartenS * 1000;
        let r;
        for (;;) {
            r = db.alle(`SELECT id,daten FROM updates WHERE bot=? AND id>=? ORDER BY id LIMIT ${grenze}`, [
                bot,
                offset,
            ]);
            if (r.length || Date.now() >= ende || this.signal?.aborted) break;
            await new Promise(res => {
                const f = b => {
                    if (b === bot) fertig();
                };
                const fertig = () => {
                    timer.clear(tm);
                    db.off('update', f);
                    this.signal?.removeEventListener?.('abort', fertig);
                    res();
                };
                const tm = timer.timeout(fertig, Math.min(5000, Math.max(50, ende - Date.now())));
                db.on('update', f);
                this.signal?.addEventListener?.('abort', fertig);
            });
            this.B.lebenszeichen(bot, this.b.programm || 'Programm');
        }
        return r.map(z => ({ update_id: z.id, ...jl(z.daten, {}) }));
    }

    /* ----- Senden */

    static format(pm) {
        pm = String(pm).toLowerCase();
        return ['html', 'markdown', 'markdownv2'].includes(pm) ? pm : '';
    }

    /** reply_markup: inline_keyboard bleibt an der Nachricht, keyboard/remove_keyboard setzt die Tastatur des Empfängers */
    static markupInline(mk) {
        if (!mk || typeof mk !== 'object' || !mk.inline_keyboard || !mk.inline_keyboard.length) return '';
        const rows = [];
        for (const row of [].concat(mk.inline_keyboard)) {
            const r = [];
            for (const b of [].concat(row || []))
                if (b && typeof b === 'object' && b.text !== undefined) {
                    const x = {};
                    for (const k of ['text', 'callback_data', 'url', 'icon', 'copy_text'])
                        if (b[k] !== undefined) x[k] = b[k];
                    r.push(x);
                }
            if (r.length) rows.push(r);
        }
        return rows.length ? j({ inline_keyboard: rows }) : '';
    }

    tastaturSetzen(chat, mk) {
        if (!mk || typeof mk !== 'object') return;
        const ziel = this.K.mitglieder(chat)
            .filter(mg => mg.t[0] === 'u')
            .map(mg => mg.t);
        let wert;
        if (mk.remove_keyboard) wert = '';
        else if (mk.keyboard && mk.keyboard.length) {
            const rows = [];
            for (const row of [].concat(mk.keyboard)) {
                const r = [].concat(row || []).map(b =>
                    b && typeof b === 'object'
                        ? {
                              text: String(b.text ?? ''),
                              icon: String(b.icon ?? ''),
                              ...(b.request_location ? { ort: true } : {}),
                              ...(b.request_contact ? { kontakt: true } : {}),
                          }
                        : { text: String(b) },
                );
                if (r.length) rows.push(r);
            }
            wert = j({
                rows,
                einmal: !!mk.one_time_keyboard,
                klein: !!mk.resize_keyboard,
                platzhalter: String(mk.input_field_placeholder || ''),
            });
        } else return;
        for (const t of ziel) this.db.tu('UPDATE mitglieder SET tastatur=? WHERE chat=? AND t=?', [wert, chat, t]);
        this.db.takt(chat, 'tastatur');
    }

    /** Ohne chat_id: an alle bestehenden Bot-Chats erlaubter Benutzer, mindestens an den Besitzer (wie Modul 0.1.5) */
    standardChats() {
        const bot = this.bot();
        const b = this.db.eins('SELECT besitzer FROM bots WHERE id=?', [bot]);
        const ids = [];
        for (const r of this.db.alle(
            "SELECT c.id, (SELECT m2.t FROM mitglieder m2 WHERE m2.chat=c.id AND m2.t<>? LIMIT 1) AS wer FROM chats c JOIN mitglieder m ON m.chat=c.id AND m.t=? WHERE c.art='bot'",
            [`b${bot}`, `b${bot}`],
        )) {
            const wer = String(r.wer || '');
            if (wer === '' || wer[0] !== 'u' || !this.B.erlaubt(bot, parseInt(wer.slice(1), 10))) continue;
            ids.push(r.id);
        }
        if (!ids.length && b && this.db.feld('SELECT 1 FROM benutzer WHERE id=?', [b.besitzer]))
            ids.push(this.K.privat(`b${bot}`, `u${b.besitzer}`));
        return [...new Set(ids)];
    }

    senden(p, f) {
        const K = this.K;
        if (String(p.chat_id ?? '').trim() === '') {
            let erstes = null;
            for (const sc of this.standardChats()) {
                const r = this.senden({ ...p, chat_id: `-${sc}` }, { ...f });
                erstes = erstes || r;
            }
            if (erstes === null) throw new ChatFehler('chat_id fehlt', 400);
            return erstes;
        }
        const c = K.chatVonBot(this.bot(), p.chat_id);
        const chat = K.chat(c);
        const mg = K.mitglied(c, this.ich());
        if (!mg) throw new ChatFehler('Forbidden: bot is not a member of the chat', 403);
        if (chat.art === 'kanal' && !K.darfSchreiben(chat, mg))
            throw new ChatFehler('Forbidden: bot is not an administrator of the channel', 403);
        if (p.parse_mode !== undefined) f.format = BotApi.format(BotApi.s(p, 'parse_mode'));
        f.leise = BotApi.b(p, 'disable_notification');
        const antwort =
            Number(
                p.reply_to_message_id ??
                    (p.reply_parameters && typeof p.reply_parameters === 'object' ? p.reply_parameters.message_id : 0),
            ) || 0;
        let a;
        if (antwort && (a = K.nachricht(antwort)) && a.chat === c) f.antwort = antwort;
        if (p.message_thread_id !== undefined) f.thema = Number(p.message_thread_id) || 0;
        const mk = p.reply_markup ?? null;
        const inl = BotApi.markupInline(mk);
        if (inl !== '') f.markup = JSON.parse(inl);
        if (
            BotApi.b(p, 'disable_web_page_preview') ||
            (p.link_preview_options && typeof p.link_preview_options === 'object' && p.link_preview_options.is_disabled)
        )
            f.daten = { ...(f.daten || {}), ohne_vorschau: true };
        const id = K.senden(c, this.ich(), f);
        if (mk && typeof mk === 'object' && inl === '') this.tastaturSetzen(c, mk);
        return this.B.tgNachricht(K.nachricht(id), this.bot(), chat);
    }

    async medien(m, p) {
        let [feld, art] = MEDIEN[m];
        const a = await this.dateiHolen(p[feld] ?? '', feld, feld);
        if (m === 'sendDocument' || m === 'sendSticker') art = m === 'sendSticker' ? 'sticker' : 'datei';
        const d = {};
        if (p.duration !== undefined) d.dauer = Number(p.duration) || 0;
        return this.senden(p, { art, text: BotApi.s(p, 'caption'), anhaenge: [a], daten: d });
    }

    async mediaGroup(p) {
        const liste = Array.isArray(p.media) ? p.media : [];
        if (liste.length < 1 || liste.length > 10)
            throw new ChatFehler('Bad Request: media must include 1-10 items', 400);
        const gruppe = hex(6);
        const out = [];
        for (const it of liste) {
            const a = await this.dateiHolen(it?.media ?? '', 'datei');
            const art =
                { photo: 'foto', video: 'video', audio: 'audio', document: 'datei' }[String(it?.type || '')] ||
                this.K.artAus(a.mime);
            const q = { ...p };
            delete q.reply_markup;
            if (it?.parse_mode !== undefined) q.parse_mode = it.parse_mode;
            out.push(this.senden(q, { art, text: String(it?.caption ?? ''), anhaenge: [a], gruppe }));
        }
        return out;
    }

    /** Datei aus Upload (Feld oder attach://), file_id, http(s)-URL oder data:-URL */
    async dateiHolen(wert, std, feld = '') {
        const K = this.K;
        const w = typeof wert === 'string' ? wert.trim() : '';
        let up = '';
        if (w.startsWith('attach://')) up = w.slice(9);
        else if (w === '' && feld !== '' && this.dateien[feld]) up = feld;
        if (up !== '') {
            const u = this.dateien[up];
            if (!u) throw new ChatFehler(`Bad Request: file upload failed (${up})`, 400);
            return K.dateiUebernehmen(u.tmp, u.name || std, u.mime || '', this.ich());
        }
        if (/^[a-f0-9]{24}$/.test(w)) {
            const d = K.datei(w);
            if (!d || !K.dateiSichtbar(w, this.ich())) throw new ChatFehler('Bad Request: wrong file identifier', 400);
            return d;
        }
        const dm = w.match(/^data:([a-z0-9.+/-]+)?(;base64)?,(.*)$/is);
        if (dm) {
            let inhalt;
            try {
                inhalt = dm[2] ? Buffer.from(dm[3], 'base64') : Buffer.from(decodeURIComponent(dm[3]));
            } catch {
                throw new ChatFehler('Bad Request: invalid data URL', 400);
            }
            const mime = dm[1] || 'application/octet-stream';
            const end =
                {
                    'image/png': 'png',
                    'image/jpeg': 'jpg',
                    'image/gif': 'gif',
                    'image/webp': 'webp',
                    'audio/ogg': 'ogg',
                    'video/mp4': 'mp4',
                    'application/pdf': 'pdf',
                }[mime] || 'bin';
            return K.dateiAblegen(inhalt, `${std}.${end}`, mime, this.ich());
        }
        if (/^https?:\/\//i.test(w)) {
            let r;
            try {
                r = await fetch(w, {
                    redirect: 'follow',
                    signal: AbortSignal.timeout(25000),
                    headers: { 'User-Agent': `GLX-Chat/${this.S.version}` },
                });
            } catch {
                throw new ChatFehler('Bad Request: failed to get HTTP URL content', 400);
            }
            if (!r.ok) throw new ChatFehler(`Bad Request: failed to get HTTP URL content (HTTP ${r.status})`, 400);
            const inhalt = Buffer.from(await r.arrayBuffer());
            if (!inhalt.length || inhalt.length > DATEI_GRENZE)
                throw new ChatFehler('Bad Request: failed to get HTTP URL content', 400);
            const mime = String(r.headers.get('content-type') || '')
                .split(';')[0]
                .trim();
            let name = std;
            try {
                name = decodeURIComponent(path.basename(new URL(w).pathname)) || std;
            } catch {
                /* egal */
            }
            return K.dateiAblegen(inhalt, name, mime, this.ich());
        }
        throw new ChatFehler(`Bad Request: there is no ${feld || 'file'} in the request`, 400);
    }

    /** Nachricht im Chat, optional nur eigene */
    meine(chat, id, nurEigene = true) {
        const n = this.K.nachricht(id);
        if (!n || n.chat !== chat || n.geloescht) throw new ChatFehler('Bad Request: message not found', 400);
        if (nurEigene && n.von !== this.ich()) throw new ChatFehler("Bad Request: message can't be edited", 400);
        return n;
    }

    aendern(n, set) {
        const erlaubt = ['text', 'format', 'markup', 'bearbeitet', 'art', 'anhaenge', 'daten'];
        const k = Object.keys(set).filter(x => erlaubt.includes(x));
        this.db.tu(`UPDATE nachrichten SET ${k.map(x => `${x}=?`).join(',')} WHERE id=?`, [
            ...k.map(x => set[x]),
            n.id,
        ]);
        this.db.takt(n.chat, 'aendern', { id: n.id });
        return this.B.tgNachricht(this.K.nachricht(n.id), this.bot());
    }
}

module.exports = { Bot, BotApi };
