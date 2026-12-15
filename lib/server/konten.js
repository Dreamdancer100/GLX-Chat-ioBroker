'use strict';
const timer = require('../timer');
/**
 * GLX Chat Server – Konten: Benutzer, Passwörter, Sitzungen (Cookie + CSRF), App-Passwörter (für Apps, ioBroker, Node-RED),
 * Anmeldung per Login-Ablauf (/login/v2 wie GLX Cloud und Nextcloud) und Einladungen.
 * © 2026 GLX Tools – glx-tools.de
 */
const crypto = require('node:crypto');
const { ChatFehler, jetzt, mbs, hex } = require('./db');

const SITZUNG_TAGE = 60;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

class Konten {
    constructor(S) {
        this.S = S;
        this.db = S.db;
        this.fehlversuche = new Map();
    }

    anzahl() {
        return this.db.feld('SELECT COUNT(*) FROM benutzer') || 0;
    }

    /* ------------------------------------------------------------ Passwörter */

    static hashen(pw) {
        const salz = crypto.randomBytes(16);
        const h = crypto.scryptSync(String(pw), salz, 32, { N: 16384, r: 8, p: 1 });
        return `scrypt$${salz.toString('base64')}$${h.toString('base64')}`;
    }
    static pruefen(pw, gespeichert) {
        const [art, salz, h] = String(gespeichert || '').split('$');
        if (art !== 'scrypt' || !salz || !h) return false;
        const ist = crypto.scryptSync(String(pw), Buffer.from(salz, 'base64'), 32, { N: 16384, r: 8, p: 1 });
        const soll = Buffer.from(h, 'base64');
        return soll.length === ist.length && crypto.timingSafeEqual(ist, soll);
    }

    static nameOk(name) {
        return /^[a-z0-9][a-z0-9._-]{1,31}$/i.test(name) && !/bot$/i.test(name);
    }

    /** Neues Konto. Das erste Konto wird Verwalter. */
    anlegen({ name, passwort, anzeige = '', email = '', sprache = 'de' }) {
        name = String(name || '')
            .trim()
            .replace(/^@+/, '');
        if (!Konten.nameOk(name))
            throw new ChatFehler(
                sprache === 'de'
                    ? 'Benutzername: 2 bis 32 Zeichen aus Buchstaben, Ziffern, Punkt, - und _ (darf nicht auf "bot" enden).'
                    : 'User name: 2 to 32 characters of letters, digits, dot, - and _ (must not end with "bot").',
            );
        if (String(passwort || '').length < 8)
            throw new ChatFehler(
                sprache === 'de'
                    ? 'Das Passwort braucht mindestens 8 Zeichen.'
                    : 'The password needs at least 8 characters.',
            );
        if (
            this.db.feld('SELECT 1 FROM benutzer WHERE name=? COLLATE NOCASE', [name]) ||
            this.db.feld('SELECT 1 FROM bots WHERE username=? COLLATE NOCASE', [name])
        )
            throw new ChatFehler(
                sprache === 'de' ? 'Dieser Benutzername ist schon vergeben.' : 'This user name is already taken.',
            );
        email = String(email || '').trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
            throw new ChatFehler(
                sprache === 'de'
                    ? 'Bitte eine gültige E-Mail-Adresse eingeben.'
                    : 'Please enter a valid email address.',
            );
        const rolle = this.anzahl() === 0 ? 'verwalter' : 'benutzer';
        this.db.tu('INSERT INTO benutzer(name,anzeige,email,sprache,rolle,hash,erstellt) VALUES(?,?,?,?,?,?,?)', [
            name,
            mbs(String(anzeige || '').trim(), 64),
            email,
            ['de', 'en', 'fr', 'it', 'es', 'nl'].includes(sprache) ? sprache : 'de',
            rolle,
            Konten.hashen(passwort),
            jetzt(),
        ]);
        const id = this.db.neueId();
        this.S.kern.privat(`u${id}`, `u${id}`);
        this.S.ereignis?.('benutzer', { id, name, rolle });
        return id;
    }

    benutzer(id) {
        return this.db.eins('SELECT * FROM benutzer WHERE id=? AND aktiv=1', [id]);
    }

    /** Name + Passwort prüfen (mit Bremse gegen Durchprobieren) */
    async anmelden(name, passwort, ip) {
        const f = this.fehlversuche.get(ip) || { n: 0, bis: 0 };
        if (f.bis > Date.now())
            throw new ChatFehler(
                'Zu viele Versuche. Bitte eine Minute warten. / Too many attempts, please wait a minute.',
                429,
            );
        const b = this.db.eins(
            "SELECT * FROM benutzer WHERE (name=? COLLATE NOCASE OR (email<>'' AND email=? COLLATE NOCASE)) AND aktiv=1",
            [String(name || '').trim(), String(name || '').trim()],
        );
        if (!b || !Konten.pruefen(passwort, b.hash)) {
            f.n++;
            if (f.n >= 8) {
                f.bis = Date.now() + 60000;
                f.n = 0;
            }
            this.fehlversuche.set(ip, f);
            await new Promise(r => timer.timeout(r, 600));
            throw new ChatFehler('Benutzername oder Passwort falsch. / Wrong user name or password.', 401);
        }
        this.fehlversuche.delete(ip);
        return b;
    }

    passwortAendern(id, alt, neu) {
        const b = this.benutzer(id);
        if (!b || !Konten.pruefen(alt, b.hash)) throw new ChatFehler('Altes Passwort stimmt nicht.', 403);
        if (String(neu || '').length < 8) throw new ChatFehler('Das Passwort braucht mindestens 8 Zeichen.');
        this.db.tu('UPDATE benutzer SET hash=? WHERE id=?', [Konten.hashen(neu), id]);
    }

    /* ------------------------------------------------------------ Sitzungen */

    sitzungNeu(benutzer, geraet = '') {
        const token = crypto.randomBytes(32).toString('base64url');
        const csrf = hex(16);
        this.db.tu('INSERT INTO sitzungen(hash,benutzer,csrf,erstellt,zuletzt,geraet) VALUES(?,?,?,?,?,?)', [
            sha(token),
            benutzer,
            csrf,
            jetzt(),
            jetzt(),
            mbs(geraet, 200),
        ]);
        if (Math.random() < 0.05) this.db.tu('DELETE FROM sitzungen WHERE zuletzt<?', [jetzt() - SITZUNG_TAGE * 86400]);
        return { token, csrf };
    }
    sitzung(token) {
        if (!token) return null;
        const s = this.db.eins('SELECT * FROM sitzungen WHERE hash=?', [sha(token)]);
        if (!s || s.zuletzt < jetzt() - SITZUNG_TAGE * 86400) return null;
        const b = this.benutzer(s.benutzer);
        if (!b) return null;
        if (s.zuletzt < jetzt() - 300) this.db.tu('UPDATE sitzungen SET zuletzt=? WHERE hash=?', [jetzt(), s.hash]);
        return { benutzer: b, csrf: s.csrf };
    }
    sitzungEnde(token) {
        if (token) this.db.tu('DELETE FROM sitzungen WHERE hash=?', [sha(token)]);
    }

    /* ------------------------------------------------------------ App-Passwörter */

    appPasswortNeu(benutzer, geraet) {
        const pw = [0, 1, 2, 3, 4].map(() => crypto.randomBytes(4).toString('hex')).join('-');
        this.db.tu('INSERT INTO apppw(benutzer,hash,geraet,erstellt) VALUES(?,?,?,?)', [
            benutzer,
            sha(pw),
            mbs(geraet, 200),
            jetzt(),
        ]);
        return pw;
    }
    /** Basic user:pw oder Bearer pw → Benutzer */
    appPasswort(user, pw) {
        const a = this.db.eins('SELECT * FROM apppw WHERE hash=?', [sha(pw)]);
        if (!a) return null;
        const b = this.benutzer(a.benutzer);
        if (!b || (user !== null && user !== undefined && String(user).toLowerCase() !== b.name.toLowerCase()))
            return null;
        if (a.zuletzt < jetzt() - 300) this.db.tu('UPDATE apppw SET zuletzt=? WHERE id=?', [jetzt(), a.id]);
        return b;
    }
    appPasswoerter(benutzer) {
        return this.db.alle('SELECT id, geraet, erstellt, zuletzt FROM apppw WHERE benutzer=? ORDER BY id', [benutzer]);
    }
    appPasswortWeg(benutzer, id) {
        return this.db.tu('DELETE FROM apppw WHERE id=? AND benutzer=?', [id, benutzer]);
    }

    /* ------------------------------------------------------------ Login-Ablauf v2 */

    flowNeu(geraet) {
        this.db.tu('DELETE FROM loginflows WHERE erstellt<?', [jetzt() - 20 * 60]);
        const token = crypto.randomBytes(32).toString('base64url');
        const code = crypto.randomBytes(24).toString('base64url');
        this.db.tu('INSERT INTO loginflows(token,code,geraet,erstellt) VALUES(?,?,?,?)', [
            token,
            code,
            mbs(geraet, 200),
            jetzt(),
        ]);
        return { token, code };
    }
    flowCode(code) {
        return this.db.eins('SELECT * FROM loginflows WHERE code=? AND erstellt>=?', [
            String(code || ''),
            jetzt() - 20 * 60,
        ]);
    }
    flowErlauben(code, benutzer) {
        const f = this.flowCode(code);
        if (!f) throw new ChatFehler('Anmeldung abgelaufen. Bitte im Programm neu starten.', 404);
        const pw = this.appPasswortNeu(benutzer, f.geraet);
        this.db.tu('UPDATE loginflows SET benutzer=?, pw=? WHERE code=?', [benutzer, pw, f.code]);
    }
    /** Einmal abholen, danach ist der Ablauf weg */
    flowAbholen(token) {
        const f = this.db.eins('SELECT * FROM loginflows WHERE token=? AND erstellt>=?', [
            String(token || ''),
            jetzt() - 20 * 60,
        ]);
        if (!f || !f.benutzer || !f.pw) return null;
        this.db.tu('DELETE FROM loginflows WHERE token=?', [f.token]);
        const b = this.benutzer(f.benutzer);
        return b ? { loginName: b.name, appPassword: f.pw } : null;
    }

    /* ------------------------------------------------------------ Einladungen */

    einladen(email, von, tage = 7, mehrfach = false) {
        const code = crypto.randomBytes(18).toString('base64url');
        this.db.tu('INSERT INTO einladungen(code,email,mehrfach,bis,von,erstellt) VALUES(?,?,?,?,?,?)', [
            code,
            String(email || ''),
            mehrfach ? 1 : 0,
            jetzt() + tage * 86400,
            von,
            jetzt(),
        ]);
        return { code, link: `${this.S.basis() || ''}/einladung/${code}` };
    }
    einladung(code) {
        return this.db.eins('SELECT * FROM einladungen WHERE code=? AND bis>=?', [String(code || ''), jetzt()]);
    }
    einladungEinloesen(code) {
        const e = this.einladung(code);
        if (e && !e.mehrfach) this.db.tu('DELETE FROM einladungen WHERE code=?', [e.code]);
    }
}

module.exports = { Konten };
