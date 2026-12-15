'use strict';
const timer = require('./timer');
/**
 * Anmeldung mit dem GLX-Chat-Konto (Login-Ablauf der GLX Cloud), um Bots zu wählen
 * oder neu anzulegen, ohne den Schlüssel von Hand zu kopieren.
 * Das App-Passwort bleibt nur im Speicher und wird nach dem Übernehmen wieder gelöscht.
 */
const crypto = require('node:crypto');
const { GlxBotClient } = require('./glxBotClient');

class GlxKonto {
    constructor(opt = {}) {
        this.log = opt.log || { debug() {}, info() {}, warn() {} };
        this.name = opt.name || 'ioBroker';
        this.flow = null;
        this.konto = null; // { basis, user, pw, ua }
        this.timer = null;
    }

    async anfrage(basis, pfad, opt = {}) {
        const h = { 'Content-Type': 'application/json', 'User-Agent': opt.ua || this.ua || 'GLX Chat ioBroker' };
        if (this.konto && opt.konto !== false)
            h.Authorization = `Basic ${Buffer.from(`${this.konto.user}:${this.konto.pw}`).toString('base64')}`;
        const r = await fetch(basis + pfad, {
            method: opt.methode || 'POST',
            headers: h,
            body: opt.methode === 'GET' || opt.methode === 'DELETE' ? undefined : JSON.stringify(opt.body || {}),
            signal: AbortSignal.timeout(15000),
        });
        const t = await r.text();
        let j = null;
        try {
            j = JSON.parse(t);
        } catch {
            /* kein JSON */
        }
        return { status: r.status, j };
    }

    /** Startet die Anmeldung. Gibt die Adresse der Anmeldeseite zurück. */
    async starten(url) {
        const basis = GlxBotClient.adresse(url);
        if (!basis) throw new Error('Bitte zuerst die Adresse der GLX Cloud eintragen.');
        this.stopp();
        this.konto = null;
        this.ua = `GLX Chat ioBroker (${this.name}) k:${crypto.randomBytes(6).toString('hex')}`;
        // Kunden tippen oft nur die Homepage (glx-tools.de): dann auch cloud.<domain> probieren
        const kandidaten = [basis];
        try {
            const u = new URL(basis);
            if (!/^cloud\./i.test(u.hostname) && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && u.hostname.includes('.'))
                kandidaten.push(
                    `${u.protocol}//cloud.${u.hostname.replace(/^www\./i, '')}${u.port ? `:${u.port}` : ''}`,
                );
        } catch {
            /* egal */
        }
        let r = null;
        let gefunden = '';
        let letzter = '';
        for (const k of kandidaten) {
            try {
                const x = await this.anfrage(k, '/login/v2', { konto: false });
                if (x.status === 200 && x.j?.login && x.j?.poll?.token) {
                    r = x;
                    gefunden = k;
                    break;
                }
                letzter = `HTTP ${x.status}`;
            } catch (e) {
                letzter = e.cause?.code || e.message;
            }
        }
        if (!r)
            throw new Error(
                `Unter dieser Adresse wurde keine GLX Cloud gefunden (${letzter}). Trag die Adresse ein, mit der du deine GLX Cloud im Browser öffnest, z. B. https://cloud.deinname.de.`,
            );
        const basisNeu = gefunden;
        this.flow = { basis: basisNeu, token: r.j.poll.token, ende: Date.now() + 19 * 60000 };
        const runde = async () => {
            if (!this.flow) return;
            if (Date.now() > this.flow.ende) {
                this.flow = null;
                return;
            }
            try {
                const p = await this.anfrage(this.flow.basis, '/login/v2/poll', {
                    konto: false,
                    body: { token: this.flow.token },
                });
                if (p.status === 200 && p.j?.appPassword) {
                    this.konto = { basis: this.flow.basis, user: p.j.loginName, pw: p.j.appPassword };
                    this.flow = null;
                    this.log.info(`Angemeldet als ${this.konto.user}`);
                    return;
                }
            } catch (e) {
                this.log.debug(`Anmeldung: ${e.message}`);
            }
            this.timer = timer.timeout(runde, 2000);
        };
        this.timer = timer.timeout(runde, 2000);
        return { login: r.j.login, basis: basisNeu };
    }

    stopp() {
        timer.clear(this.timer);
        this.timer = null;
        this.flow = null;
    }

    status() {
        return this.konto
            ? { angemeldet: true, user: this.konto.user, basis: this.konto.basis }
            : { angemeldet: false, wartet: !!this.flow };
    }

    async chat(m, p = {}) {
        if (!this.konto) throw new Error('Bitte zuerst mit GLX Chat anmelden.');
        const r = await this.anfrage(this.konto.basis, '/m/chat/api', { body: { m, p } });
        if (r.status === 404)
            throw new Error(
                'Auf der Cloud ist das Chat-Modul nicht installiert oder nicht aktiv (Cloud › Setup › Lizenzen / Module).',
            );
        if (r.status === 401) {
            this.konto = null;
            throw new Error('Anmeldung abgelaufen. Bitte noch einmal anmelden.');
        }
        if (!r.j?.ok) throw new Error(r.j?.fehler || r.j?.text || r.j?.description || `Fehler ${r.status}`);
        return r.j.d;
    }

    async bots() {
        return (await this.chat('bots')).filter(b => b.mein);
    }

    /** Vorhandenen Bot wählen (Schlüssel wird übernommen) oder neuen Bot anlegen. */
    async uebernehmen(wahl, name) {
        let bot,
            key,
            neuerSchluessel = false;
        if (!wahl || wahl === 'neu') {
            const n = String(name || '').trim() || `ioBroker ${this.name}`;
            const basisName =
                n
                    .toLowerCase()
                    .normalize('NFKD')
                    .replace(/[^a-z0-9]+/g, '_')
                    .replace(/^_+|_+$/g, '')
                    .replace(/^([^a-z])/, 'b$1')
                    .replace(/_?bot$/, '')
                    .slice(0, 20) || 'iobroker';
            let fehler;
            for (let i = 0; i < 4 && !key; i++) {
                const user = `${basisName.length < 3 ? `iob_${basisName}` : basisName}${i ? `_${crypto.randomBytes(2).toString('hex')}` : ''}_bot`;
                try {
                    const r = await this.chat('botNeu', {
                        name: n,
                        username: user,
                        beschreibung: `ioBroker ${this.name}`,
                    });
                    bot = r.bot;
                    key = r.schluessel;
                } catch (e) {
                    fehler = e;
                }
            }
            if (!key) throw fehler || new Error('Bot konnte nicht angelegt werden.');
            // nur der Besitzer darf den neuen Bot benutzen, weitere Personen lassen sich in GLX Chat freigeben
            try {
                await this.chat('botAendern', { id: bot.id, erlaubt: [] });
            } catch {
                /* egal */
            }
        } else {
            const id = Number(wahl);
            bot = (await this.bots()).find(b => b.id === id);
            if (!bot) throw new Error('Diesen Bot gibt es nicht mehr.');
            // vorhandenen Schlüssel übernehmen, damit andere Programme mit diesem Bot verbunden bleiben
            try {
                key = (await this.chat('botSchluesselLesen', { id })).schluessel || null;
            } catch {
                key = null;
            }
            if (!key) {
                key = (await this.chat('botSchluessel', { id })).schluessel;
                neuerSchluessel = true;
            }
        }
        const basis = this.konto.basis;
        await this.abmelden();
        return { basis, key, bot, neuerSchluessel };
    }

    /** App-Passwort wieder löschen, damit nichts übrig bleibt */
    async abmelden() {
        if (!this.konto) return;
        try {
            const r = await this.anfrage(this.konto.basis, '/api/apppasswoerter', { methode: 'GET' });
            const meins = (Array.isArray(r.j) ? r.j : []).filter(a => a.geraet === this.ua);
            for (const a of meins)
                await this.anfrage(this.konto.basis, `/api/apppasswoerter/${a.id}`, { methode: 'DELETE' });
        } catch (e) {
            this.log.debug(`App-Passwort löschen: ${e.message}`);
        }
        this.konto = null;
    }
}

module.exports = { GlxKonto };
