'use strict';
/**
 * GLX Chat Server – Menü auf dem Server (für GLX Chat Menü, ioBroker, Node-RED). Nachbau von lib/Menue.php.
 * Navigation macht der Server allein, Aktions-Buttons gehen als Update "menu_action" an den Bot, der mit answerMenuAction antwortet.
 * © 2026 GLX Tools – glx-tools.de
 */
const { ChatFehler, jetzt, j, jl, mbs, hex, zufall } = require('./db');

const NAV_ZURUECK = '◀️ Zurück';
const NAV_HOME = '🏠 Start';
const lc = s =>
    String(s ?? '')
        .trim()
        .toLowerCase();

class Menue {
    constructor(S) {
        this.S = S;
        this.db = S.db;
        this.K = S.kern;
    }

    benutzerAus(bot, p) {
        const arr = v => (v === undefined || v === null ? [] : [].concat(v));
        const ids = [
            ...arr(p.chat_ids),
            ...(p.chat_id !== undefined ? [p.chat_id] : []),
            ...arr(p.usernames),
            ...arr(p.user),
            ...arr(p.users),
        ];
        const out = [];
        if (!ids.length) {
            for (const u of this.K.benutzerListe()) if (this.S.bot.erlaubt(bot, u.id)) out.push(u.id);
            return out;
        }
        // Unbekannte oder nicht erlaubte Namen überspringen (z. B. Telegram-Namen aus einem Import); nur wenn keiner passt, Fehler
        const fehlt = [];
        for (const id of ids) {
            const t = this.K.finde(String(id));
            if (!t || t[0] !== 'u' || !this.S.bot.erlaubt(bot, parseInt(t.slice(1), 10))) {
                fehlt.push(String(id));
                continue;
            }
            out.push(parseInt(t.slice(1), 10));
        }
        if (!out.length) throw new ChatFehler(`Bad Request: user not found: ${fehlt.join(', ')}`, 400);
        return [...new Set(out)];
    }

    /** Menü prüfen und säubern */
    pruefen(m) {
        if (!m || typeof m !== 'object' || !m.pages || typeof m.pages !== 'object' || !Object.keys(m.pages).length)
            throw new ChatFehler('Bad Request: menu.pages missing', 400);
        const start = String(m.start ?? Object.keys(m.pages)[0]);
        if (!m.pages[start]) throw new ChatFehler('Bad Request: menu.start must name a page', 400);
        if (Object.keys(m.pages).length > 500) throw new ChatFehler('Bad Request: too many pages', 400);
        const seiten = {};
        for (const [name, pg] of Object.entries(m.pages)) {
            const rows = [];
            for (const row of [].concat(pg?.rows || [])) {
                const r = [];
                for (const b of [].concat(row || [])) {
                    if (!b || typeof b !== 'object' || String(b.text ?? '').trim() === '') continue;
                    const x = {};
                    for (const k of [
                        'text',
                        'icon',
                        'goto',
                        'action',
                        'value',
                        'back',
                        'home',
                        'url',
                        'menu',
                        'confirm',
                        'id',
                    ])
                        if (b[k] !== undefined) x[k] = b[k];
                    r.push(x);
                }
                if (r.length) rows.push(r.slice(0, 12));
            }
            seiten[String(name)] = {
                text: mbs(String(pg?.text ?? ''), 4000),
                parse_mode: String(pg?.parse_mode ?? ''),
                rows: rows.slice(0, 30),
                ...(pg?.nav !== undefined ? { nav: !!pg.nav } : {}),
            };
        }
        const starts = []
            .concat(m.starts || [])
            .map(s => String(s).trim())
            .filter(s => s !== '');
        return {
            start,
            starts: starts.slice(0, 20),
            nav: !!m.nav,
            zurueck: String(m.zurueck ?? NAV_ZURUECK),
            home: String(m.home ?? NAV_HOME),
            name: String(m.name ?? ''),
            pages: seiten,
            menus: m.menus && typeof m.menus === 'object' ? m.menus : [],
        };
    }

    setzen(bot, p) {
        const menue = this.pruefen(p.menu ?? null);
        for (const u of this.benutzerAus(bot, p)) {
            const alt = this.db.eins('SELECT * FROM menues WHERE bot=? AND benutzer=?', [bot, u]);
            const seite = alt && menue.pages[alt.seite] ? alt.seite : menue.start;
            this.db.tu(
                'INSERT INTO menues(bot,benutzer,menue,seite,verlauf,offen) VALUES(?,?,?,?,?,?) ON CONFLICT(bot,benutzer) DO UPDATE SET menue=excluded.menue, seite=excluded.seite',
                [bot, u, j(menue), seite, alt ? alt.verlauf : '[]', alt ? alt.offen : 0],
            );
            this.db.takt(this.K.privat(`b${bot}`, `u${u}`), 'tastatur');
        }
        return true;
    }

    holen(bot, p) {
        const u = this.benutzerAus(bot, p)[0] || 0;
        const r = this.db.eins('SELECT menue FROM menues WHERE bot=? AND benutzer=?', [bot, u]);
        return r ? jl(r.menue, null) : null;
    }

    loeschen(bot, p) {
        for (const u of this.benutzerAus(bot, p)) {
            this.db.tu('DELETE FROM menues WHERE bot=? AND benutzer=?', [bot, u]);
            this.db.takt(this.K.privat(`b${bot}`, `u${u}`), 'tastatur');
        }
        return true;
    }

    oeffnen(bot, p) {
        for (const u of this.benutzerAus(bot, p)) {
            const r = this.db.eins('SELECT * FROM menues WHERE bot=? AND benutzer=?', [bot, u]);
            if (!r) continue;
            const m = jl(r.menue, {});
            const seite = p.page !== undefined && m.pages?.[String(p.page)] ? String(p.page) : m.start;
            this.db.tu("UPDATE menues SET seite=?, verlauf='[]', offen=1 WHERE bot=? AND benutzer=?", [seite, bot, u]);
            const c = this.K.privat(`b${bot}`, `u${u}`);
            const text = p.text !== undefined ? String(p.text) : String(m.pages?.[seite]?.text ?? '');
            if (text.trim() !== '')
                this.K.senden(c, `b${bot}`, {
                    text: this.platzhalter(bot, text),
                    format: Menue.fmt(p.parse_mode ?? m.pages?.[seite]?.parse_mode ?? ''),
                });
            this.db.takt(c, 'tastatur');
        }
        return true;
    }

    schliessen(bot, p) {
        for (const u of this.benutzerAus(bot, p)) {
            this.db.tu('UPDATE menues SET offen=0 WHERE bot=? AND benutzer=?', [bot, u]);
            this.db.takt(this.K.privat(`b${bot}`, `u${u}`), 'tastatur');
        }
        return true;
    }

    werte(bot, p) {
        const w = p.values && typeof p.values === 'object' ? p.values : {};
        for (const [k, v] of Object.entries(w))
            this.db.tu('INSERT INTO menuewerte(bot,k,v) VALUES(?,?,?) ON CONFLICT(bot,k) DO UPDATE SET v=excluded.v', [
                bot,
                mbs(String(k), 120),
                v !== null && typeof v === 'object' ? j(v) : String(v ?? ''),
            ]);
        for (const r of this.db.alle('SELECT benutzer FROM menues WHERE bot=? AND offen=1', [bot]))
            this.db.takt(this.K.privat(`b${bot}`, `u${r.benutzer}`), 'tastatur');
        return true;
    }

    platzhalter(bot, text) {
        text = String(text);
        if (!text.includes('{v:')) return text;
        const w = {};
        for (const r of this.db.alle('SELECT k,v FROM menuewerte WHERE bot=?', [bot])) w[r.k] = r.v;
        return text.replace(/\{v:([^}]{1,120})\}/gu, (_, k) => w[k] ?? '…');
    }

    static fmt(pm) {
        pm = String(pm ?? '').toLowerCase();
        return ['html', 'markdown', 'markdownv2'].includes(pm) ? pm : '';
    }

    /** Sichtbare Buttons der aktuellen Seite (mit Zurück/Start-Zeile, Platzhalter gefüllt) */
    zeilen(bot, m, seite, mitZurueck) {
        const pg = m.pages?.[seite];
        if (!pg) return [];
        const rows = pg.rows.map(row =>
            row.map(b => ({
                text: this.platzhalter(bot, String(b.text)),
                icon: String(b.icon ?? ''),
                url: String(b.url ?? ''),
            })),
        );
        const nav = pg.nav ?? m.nav;
        if (nav && seite !== m.start) {
            const r = [];
            if (mitZurueck) r.push({ text: m.zurueck, icon: '', nav: 'zurueck' });
            r.push({ text: m.home, icon: '', nav: 'home' });
            rows.push(r);
        }
        return rows;
    }

    /** Tastatur für die Oberfläche im Bot-Chat: offenes Menü oder die Tastatur des Bots */
    tastaturFuer(bot, benutzer, mitglied) {
        const r = this.db.eins('SELECT * FROM menues WHERE bot=? AND benutzer=?', [bot, benutzer]);
        if (r && r.offen) {
            const m = jl(r.menue, {});
            const verlauf = jl(r.verlauf, []);
            return {
                menue: true,
                seite: r.seite,
                rows: this.zeilen(bot, m, r.seite, verlauf.length > 0),
                starts: m.starts,
            };
        }
        const t = jl(String(mitglied.tastatur || ''), null);
        if (t) return { menue: false, ...t, ...(r ? { starts: jl(r.menue, {}).starts || [] } : {}) };
        return r ? { menue: true, zu: true, rows: [], starts: jl(r.menue, {}).starts || [] } : null;
    }

    /** Eingabe eines Benutzers im Bot-Chat. true = vom Menü erledigt (nicht als Nachricht an den Bot). */
    eingabe(bot, benutzer, chat, n, bearbeitet) {
        if (bearbeitet || n.art !== 'text') return false;
        const r = this.db.eins('SELECT * FROM menues WHERE bot=? AND benutzer=?', [bot, benutzer]);
        if (!r) return false;
        const m = jl(r.menue, {});
        const text = String(n.text).trim();
        const klein = text.toLowerCase();
        // Startwörter (Groß/klein egal), dazu immer der Name der Startseite
        for (const s of [...(m.starts || []), m.start]) {
            if (klein === lc(s)) {
                this.zeigen(bot, benutzer, chat, m, m.start, [], true);
                return true;
            }
        }
        if (!r.offen && ['/start', '/menu', '/menü'].includes(klein)) {
            this.zeigen(bot, benutzer, chat, m, m.start, [], true);
            return true;
        }
        if (!r.offen) return false;
        const seite = String(r.seite);
        const verlauf = jl(r.verlauf, []);
        const pg = m.pages?.[seite];
        if (!pg) return false;
        const nav = pg.nav ?? m.nav;
        if (nav && seite !== m.start) {
            if (verlauf.length && text === m.zurueck) {
                const z = verlauf.pop();
                this.zeigen(bot, benutzer, chat, m, String(z), verlauf, false);
                return true;
            }
            if (text === m.home) {
                this.zeigen(bot, benutzer, chat, m, m.start, [], true);
                return true;
            }
        }
        for (const row of pg.rows)
            for (const b of row) {
                const bt = this.platzhalter(bot, String(b.text));
                const mitIcon = (String(b.icon ?? '') + bt).trim();
                const mitIcon2 = `${String(b.icon ?? '')} ${bt}`.trim();
                if (text !== bt && text !== String(b.text) && text !== mitIcon && text !== mitIcon2) continue;
                if (b.back) {
                    const z = verlauf.length ? verlauf.pop() : m.start;
                    this.zeigen(bot, benutzer, chat, m, String(z), verlauf, false);
                    return true;
                }
                if (b.home) {
                    this.zeigen(bot, benutzer, chat, m, m.start, [], true);
                    return true;
                }
                if (b.goto && m.pages[String(b.goto)]) {
                    verlauf.push(seite);
                    this.zeigen(bot, benutzer, chat, m, String(b.goto), verlauf.slice(-20), false);
                    return true;
                }
                if (b.url) return true;
                if (b.action !== undefined && b.action !== '') {
                    const id = `ma${hex(6)}`;
                    this.db.tu('INSERT INTO menueaktionen(id,bot,benutzer,chat,datum) VALUES(?,?,?,?,?)', [
                        id,
                        bot,
                        benutzer,
                        chat,
                        jetzt(),
                    ]);
                    const p = this.K.person(`u${benutzer}`);
                    this.S.bot.update(bot, {
                        menu_action: {
                            id,
                            from: {
                                id: p.id,
                                is_bot: false,
                                first_name: p.name,
                                username: p.username,
                                language_code: p.sprache,
                            },
                            chat: { id: p.id, type: 'private', first_name: p.name, username: p.username },
                            page: seite,
                            action_id: String(b.action),
                            value: b.value ?? null,
                            text: bt,
                            button_id: String(b.id ?? ''),
                            message_id: n.id,
                            date: jetzt(),
                        },
                    });
                    if (!this.S.bot.istOnline(bot)) {
                        this.db.tu('UPDATE menueaktionen SET erledigt=2 WHERE id=?', [id]);
                        this.K.senden(chat, 'sys', {
                            art: 'system',
                            daten: { was: 'bot_offline', bot: `b${bot}` },
                            nur: `u${benutzer}`,
                        });
                    }
                    return true;
                }
                // Button ohne Aktion: Text geht wie bei Telegram als normale Nachricht an den Bot
                return false;
            }
        return false;
    }

    /** Seite zeigen: Text als Bot-Nachricht, Tastatur wechselt */
    zeigen(bot, benutzer, chat, m, seite, verlauf, _neu) {
        this.db.tu('UPDATE menues SET seite=?, verlauf=?, offen=1 WHERE bot=? AND benutzer=?', [
            seite,
            j([...verlauf]),
            bot,
            benutzer,
        ]);
        const pg = m.pages?.[seite] || { text: '' };
        const text = this.platzhalter(bot, String(pg.text));
        if (text.trim() !== '')
            this.K.senden(chat, `b${bot}`, {
                text,
                format: Menue.fmt(pg.parse_mode ?? ''),
                daten: { menue_seite: seite },
            });
        this.db.takt(chat, 'tastatur');
    }

    /** Antwort des Bots auf eine Menü-Aktion */
    antwort(bot, p) {
        const id = String(p.id ?? p.menu_action_id ?? '');
        const a = this.db.eins('SELECT * FROM menueaktionen WHERE id=? AND bot=?', [id, bot]);
        if (!a) throw new ChatFehler('Bad Request: menu action unknown', 404);
        this.db.tu('UPDATE menueaktionen SET erledigt=1 WHERE id=?', [id]);
        const chat = a.chat;
        const text = String(p.text ?? '');
        if (text.trim() !== '') {
            const f = { text, format: Menue.fmt(p.parse_mode ?? '') };
            let d;
            if (typeof p.photo === 'string' && /^[a-f0-9]{24}$/.test(p.photo) && (d = this.K.datei(p.photo))) {
                f.art = 'foto';
                f.anhaenge = [d];
            }
            if (p.show_alert) this.db.takt(chat, 'hinweis', { text, fenster: true }, `u${a.benutzer}`);
            else this.K.senden(chat, `b${bot}`, f);
        }
        if (p.goto_page) {
            const r = this.db.eins('SELECT * FROM menues WHERE bot=? AND benutzer=?', [bot, a.benutzer]);
            if (r) {
                const m = jl(r.menue, {});
                if (m.pages?.[String(p.goto_page)]) {
                    const v = jl(r.verlauf, []);
                    v.push(r.seite);
                    this.zeigen(bot, a.benutzer, chat, m, String(p.goto_page), v.slice(-20), false);
                }
            }
        }
        return true;
    }

    /** Aktionen ohne Antwort nach 20 s: kurzer Hinweis nur für den Benutzer */
    zeitueberschreitung() {
        this.S.bot.wache();
        for (const a of this.db.alle(
            "SELECT * FROM menueaktionen WHERE erledigt=0 AND datum<? AND id LIKE 'ma%' LIMIT 20",
            [jetzt() - 20],
        )) {
            this.db.tu('UPDATE menueaktionen SET erledigt=3 WHERE id=?', [a.id]);
            this.K.senden(a.chat, 'sys', {
                art: 'system',
                daten: { was: 'bot_keine_antwort', bot: `b${a.bot}` },
                nur: `u${a.benutzer}`,
            });
        }
        if (zufall(0, 100) === 0) this.db.tu('DELETE FROM menueaktionen WHERE datum<?', [jetzt() - 86400]);
    }
}

module.exports = { Menue };
