'use strict';
/**
 * GLX Chat Server – Push über ntfy (Nachbau von lib/Push.php). Gesendet wird im Hintergrund, damit nichts bremst.
 * © 2026 GLX Tools – glx-tools.de
 */
const { jl, mbs } = require('./db');
const { t: CS } = require('./texte');

const STANDARD_SERVER = 'https://ntfy.glx-tools.de';
const SYM = {
    foto: '🖼 ',
    video: '🎬 ',
    audio: '🎵 ',
    sprache: '🎤 ',
    datei: '📎 ',
    ort: '📍 ',
    kontakt: '👤 ',
    umfrage: '📊 ',
    animation: 'GIF ',
    sticker: '🙂 ',
};

class Push {
    constructor(S) {
        this.S = S;
        this.db = S.db;
        this.warte = [];
        this.timer = null;
    }

    server() {
        return this.db.wert('ntfy_server', STANDARD_SERVER).replace(/\/+$/, '');
    }

    merken(benutzer, chat, n) {
        this.warte.push([benutzer, chat, n]);
        if (!this.timer)
            this.timer = setImmediate(() => {
                this.timer = null;
                this.senden().catch(e => this.S.log.debug(`Push: ${e.message}`));
            });
    }

    async senden() {
        const liste = this.warte;
        this.warte = [];
        for (const [u, chat, n] of liste) {
            for (const z of this.db.alle("SELECT * FROM push WHERE benutzer=? AND art='ntfy'", [u])) {
                const d = jl(z.daten, {});
                const topic = String(d.topic || '');
                if (topic === '') continue;
                const von = this.S.kern.person(n.von);
                const titel = chat.art === 'gruppe' || chat.art === 'kanal' ? `${chat.titel}: ${von.name}` : von.name;
                const text = d.ohne_inhalt ? CS('neue_nachricht', von.sprache) : this.vorschau(n);
                const klick = this.S.basis() ? `${this.S.basis()}/#chat=${chat.id}` : '';
                await this.ntfy(String(d.server || this.server()), topic, String(d.token || ''), titel, text, klick);
            }
        }
    }

    vorschau(n, mitSymbol = true) {
        const sym = SYM[n.art] || '';
        let t = String(n.text || '')
            .replace(/<[^>]+>/g, '')
            .trim();
        if (t === '' && sym !== '') {
            const a = jl(n.anhaenge, []);
            t = String(a[0]?.name || '');
        }
        if (n.art === 'umfrage') t = String(jl(n.daten, {}).frage || '');
        return mbs((mitSymbol ? sym : '') + t, 300);
    }

    async ntfy(server, topic, token, titel, text, klick = '') {
        if (!/^https?:\/\//i.test(server) || !/^[A-Za-z0-9_-]{1,64}$/.test(topic)) return false;
        const kopf = {
            'Content-Type': 'text/plain; charset=utf-8',
            Title: Push.kopfWert(titel),
            Tags: 'speech_balloon',
        };
        if (klick) kopf.Click = klick;
        if (token) kopf.Authorization = `Bearer ${token}`;
        try {
            const r = await fetch(`${server.replace(/\/+$/, '')}/${topic}`, {
                method: 'POST',
                headers: kopf,
                body: text,
                signal: AbortSignal.timeout(6000),
            });
            return r.status === 200;
        } catch {
            return false;
        }
    }

    /** Kopfzeilen dürfen kein UTF-8 roh enthalten: RFC 2047 */
    static kopfWert(s) {
        s = String(s).replace(/[\r\n]/g, ' ');
        return /[^\x20-\x7e]/.test(s) ? `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=` : s;
    }
}

module.exports = { Push, STANDARD_SERVER };
