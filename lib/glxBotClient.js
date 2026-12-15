'use strict';
const timer = require('./timer');
/**
 * GLX Cloud Bot-Client (gemeinsam für ioBroker GLX Chat und Node-RED GLX Cloud).
 * Spricht die Bot-API der GLX Cloud: POST <cloud>/api/bot/v1/<methode>, Header "Authorization: Bot <schluessel>".
 * Empfang per Long-Poll (getUpdates). Ohne fremde Pakete, braucht Node.js 18+ (fetch, FormData, Blob).
 */
const { EventEmitter } = require('node:events');

const WARTEZEITEN = [2, 5, 10, 30, 60]; // Sekunden zwischen Wiederverbindungen

class GlxBotError extends Error {
    constructor(code, beschreibung, methode) {
        super(`${methode}: ${code} ${beschreibung}`);
        this.code = code;
        this.description = beschreibung;
        this.method = methode;
    }
}

class GlxBotClient extends EventEmitter {
    /** Adresse aufräumen: doppelt eingefügt, Bot-Pfad mit drin, ohne https:// */
    static adresse(u) {
        let a = String(u || '').trim();
        const alle = a.match(/https?:\/\//gi);
        if (alle && alle.length > 1) a = a.slice(a.toLowerCase().lastIndexOf(alle[alle.length - 1].toLowerCase()));
        if (a && !/^https?:\/\//i.test(a)) a = `https://${a}`;
        a = a
            .replace(/\/(m\/chat\/)?api\/bot(\/v1)?(\/.*)?$/i, '')
            .replace(/\/m\/chat\/?$/i, '')
            .replace(/\/+$/, '');
        return a;
    }

    /**
     * @param {object} opt
     * @param {string} opt.url Adresse der GLX Cloud, z. B. https://cloud.example.de
     * @param {string} opt.key Bot-Schlüssel aus GLX Chat › Meine Bots
     * @param {number} [opt.pollTimeout] Sekunden für Long-Poll (max. 50)
     * @param {object} [opt.log] Objekt mit debug/info/warn/error
     */
    constructor(opt) {
        super();
        this.basis = GlxBotClient.adresse(opt.url);
        this.key = String(opt.key || '').trim();
        // Name des Programms: GLX Chat zeigt im Bot-Chat, welches Programm online/offline ist
        this.programm = String(opt.programm || 'Programm');
        this.pollTimeout = Math.min(Math.max(Number(opt.pollTimeout) || 50, 1), 50);
        this.log = opt.log || { debug() {}, info() {}, warn() {}, error() {} };
        this.laeuft = false;
        this.verbunden = false;
        this.offset = 0;
        this.me = null;
        this._abbruch = null;
        this._fehlerZahl = 0;
    }

    _adresse(methode) {
        return `${this.basis}${this.weg || '/api/bot/v1'}/${methode}`;
    }

    /**
     * Findet den Weg zur Bot-API: Ab GLX Cloud 0.8.1 leitet die Cloud /api/bot weiter,
     * davor erreicht man das Chat-Modul direkt unter /m/chat/api/bot. Steht die Adresse schon
     * auf .../m/chat, wird sie so genommen.
     */
    async _wegFinden(signal) {
        if (this.weg) return;
        if (/\/m\/[a-z0-9_-]+$/i.test(this.basis)) {
            this.weg = '/api/bot/v1';
            return;
        }
        for (const w of ['/api/bot/v1', '/m/chat/api/bot/v1']) {
            try {
                const r = await fetch(`${this.basis}${w}/getMe`, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bot ${this.key}`,
                        'X-GLX-Programm': this.programm,
                        'Content-Type': 'application/json',
                    },
                    body: '{}',
                    signal,
                });
                const j = await r.json().catch(() => null);
                if (j && typeof j.ok === 'boolean') {
                    this.weg = w;
                    return;
                }
            } catch (e) {
                if (e.name === 'AbortError') throw e;
                throw new GlxBotError(-1, `Cloud nicht erreichbar (${e.cause?.code || e.message})`, 'getMe');
            }
        }
        throw new GlxBotError(
            404,
            'Unter dieser Adresse ist kein GLX Chat zu finden. Ist das Chat-Modul in der GLX Cloud installiert?',
            'getMe',
        );
    }

    /**
     * Ruft eine Methode der Bot-API auf.
     *
     * @param {string} methode z. B. sendMessage
     * @param {object} [params] JSON-Parameter
     * @param {object|object[]} [datei] {feld, data: Buffer, name, mime} für Uploads (multipart), auch mehrere
     * @param {AbortSignal} [signal]
     */
    async call(methode, params = {}, datei = null, signal = undefined) {
        if (!this.basis || !this.key) {
            throw new GlxBotError(0, 'Cloud-Adresse oder Bot-Schlüssel fehlt', methode);
        }
        await this._wegFinden(signal);
        const kopf = { Authorization: `Bot ${this.key}`, 'X-GLX-Programm': this.programm };
        let body;
        const dateien = [].concat(datei || []).filter(d => d && d.data);
        if (dateien.length) {
            const form = new FormData();
            for (const [k, v] of Object.entries(params)) {
                if (v === undefined || v === null) continue;
                form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
            }
            for (const d of dateien)
                form.append(
                    d.feld,
                    new Blob([d.data], { type: d.mime || 'application/octet-stream' }),
                    d.name || 'datei',
                );
            body = form;
        } else {
            kopf['Content-Type'] = 'application/json';
            body = JSON.stringify(params || {});
        }
        let antwort;
        try {
            antwort = await fetch(this._adresse(methode), { method: 'POST', headers: kopf, body, signal });
        } catch (e) {
            if (e.name === 'AbortError') throw e;
            throw new GlxBotError(-1, `Cloud nicht erreichbar (${e.cause?.code || e.message})`, methode);
        }
        let json;
        try {
            json = await antwort.json();
        } catch {
            throw new GlxBotError(antwort.status, `Keine gültige Antwort der Cloud (HTTP ${antwort.status})`, methode);
        }
        if (!json || json.ok !== true) {
            throw new GlxBotError(
                json?.error_code || antwort.status,
                json?.description || 'Unbekannter Fehler',
                methode,
            );
        }
        return json.result;
    }

    /** Lädt eine Datei der Cloud (file_id) als Buffer herunter. */
    async download(fileId) {
        const info = await this.call('getFile', { file_id: fileId });
        const url = /^https?:/i.test(info.file_path || '')
            ? info.file_path
            : `${this.basis}${this.weg}/file/${info.file_path}`;
        const r = await fetch(url, { headers: { Authorization: `Bot ${this.key}`, 'X-GLX-Programm': this.programm } });
        if (!r.ok) throw new GlxBotError(r.status, 'Datei konnte nicht geladen werden', 'getFile');
        return { info, data: Buffer.from(await r.arrayBuffer()) };
    }

    /** Startet die Verbindung und den Empfang. */
    start() {
        if (this.laeuft) return;
        this.laeuft = true;
        // Runde zählen: Nach stop() + start() läuft nie eine alte Schleife weiter
        const runde = (this._runde = (this._runde || 0) + 1);
        this._schleife(runde).catch(e => this.log.error(`Empfang beendet: ${e.message}`));
    }

    stop() {
        this.laeuft = false;
        if (this._abbruch) this._abbruch.abort();
        this._setzeVerbunden(false);
        super.emit('_stop');
    }

    /** "error" ohne Zuhörer soll den Prozess nicht beenden. */
    emit(name, ...args) {
        if (name === 'error' && this.listenerCount('error') === 0) return false;
        return super.emit(name, ...args);
    }

    _setzeVerbunden(wert, grund) {
        if (this.verbunden === wert) return;
        this.verbunden = wert;
        this.emit(wert ? 'connected' : 'disconnected', wert ? this.me : grund);
    }

    async _warte(sek) {
        await new Promise(res => {
            const fertig = () => {
                timer.clear(t);
                this.off('_stop', fertig);
                res();
            };
            const t = timer.timeout(fertig, sek * 1000);
            this.on('_stop', fertig);
        });
    }

    async _schleife(runde) {
        while (this.laeuft && (runde === undefined || runde === this._runde)) {
            try {
                if (!this.verbunden) {
                    this.me = await this.call('getMe');
                    this._fehlerZahl = 0;
                    this._setzeVerbunden(true);
                }
                this._abbruch = new AbortController();
                const abbruchUhr = timer.timeout(() => this._abbruch.abort(), (this.pollTimeout + 15) * 1000);
                let updates;
                try {
                    updates = await this.call(
                        'getUpdates',
                        { offset: this.offset, timeout: this.pollTimeout },
                        null,
                        this._abbruch.signal,
                    );
                } finally {
                    timer.clear(abbruchUhr);
                }
                this._fehlerZahl = 0;
                if (runde !== undefined && runde !== this._runde) break;
                for (const u of updates || []) {
                    this.offset = Math.max(this.offset, Number(u.update_id) + 1);
                    try {
                        this.emit('update', u);
                    } catch (e) {
                        this.log.error(`Fehler beim Verarbeiten von Update ${u.update_id}: ${e.message}`);
                    }
                }
            } catch (e) {
                if (!this.laeuft || (runde !== undefined && runde !== this._runde)) break;
                if (e.name === 'AbortError') continue; // Long-Poll hing, einfach neu fragen
                const sek = WARTEZEITEN[Math.min(this._fehlerZahl, WARTEZEITEN.length - 1)];
                this._fehlerZahl++;
                if (e.code === 401)
                    this.log.error('Bot-Schlüssel ungültig. Bitte in GLX Chat unter Menü › Meine Bots prüfen.');
                else this.log.warn(`Verbindung zum Chat-Server gestört: ${e.message}. Neuer Versuch in ${sek} s.`);
                this._setzeVerbunden(false, e.message);
                this.emit('error', e);
                await this._warte(sek);
            }
        }
    }
}

module.exports = { GlxBotClient, GlxBotError };
