'use strict';
/** GLX Chat Server – kleine HTML-Seiten: Anmelden, Ersteinrichtung, Einladung, Zugriff für Programme erlauben. */
const esc = s =>
    String(s ?? '').replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

const TX = {
    de: {
        titel: 'GLX Chat',
        anmelden: 'Anmelden',
        name: 'Benutzername oder E-Mail',
        pw: 'Passwort',
        pw2: 'Passwort wiederholen',
        benutzer: 'Benutzername',
        anzeige: 'Anzeigename (optional)',
        email: 'E-Mail (optional)',
        einrichten: 'Erstes Konto anlegen',
        einrichtenText:
            'Willkommen bei deinem eigenen GLX Chat Server. Das erste Konto wird Verwalter und kann weitere Personen einladen.',
        anlegen: 'Konto anlegen',
        nurLan: 'Das erste Konto lässt sich nur aus dem Heimnetz anlegen. Öffne den Chat dafür zu Hause über die Adresse im Heimnetz (z. B. http://192.168.178.20:8096).',
        einladung: 'Einladung zu GLX Chat',
        einladungText: 'Wähle einen Benutzernamen und ein Passwort, dann kannst du loschreiben.',
        abgelaufen: 'Dieser Link ist abgelaufen oder wurde schon benutzt.',
        zugriff: 'Zugriff erlauben',
        zugriffText: 'Ein Programm möchte sich mit deinem GLX Chat verbinden:',
        erlauben: 'Erlauben',
        erlaubt: 'Erledigt. Du kannst dieses Fenster schließen und zum Programm zurückkehren.',
        angemeldetAls: 'Angemeldet als',
        ungleich: 'Die beiden Passwörter sind nicht gleich.',
        abmelden: 'Abmelden',
    },
    en: {
        titel: 'GLX Chat',
        anmelden: 'Sign in',
        name: 'User name or email',
        pw: 'Password',
        pw2: 'Repeat password',
        benutzer: 'User name',
        anzeige: 'Display name (optional)',
        email: 'Email (optional)',
        einrichten: 'Create the first account',
        einrichtenText:
            'Welcome to your own GLX Chat server. The first account becomes the administrator and can invite other people.',
        anlegen: 'Create account',
        nurLan: 'The first account can only be created from your home network. Open the chat at home using the local address (e.g. http://192.168.178.20:8096).',
        einladung: 'Invitation to GLX Chat',
        einladungText: 'Choose a user name and a password, then start chatting.',
        abgelaufen: 'This link has expired or was already used.',
        zugriff: 'Allow access',
        zugriffText: 'A program wants to connect to your GLX Chat:',
        erlauben: 'Allow',
        erlaubt: 'Done. You can close this window and return to the program.',
        angemeldetAls: 'Signed in as',
        ungleich: 'The two passwords do not match.',
        abmelden: 'Sign out',
    },
};
const sprache = req =>
    /^de\b/i.test(String(req.headers['accept-language'] || 'de')) || !req.headers['accept-language'] ? 'de' : 'en';

function rahmen(req, inhalt) {
    const t = TX[sprache(req)];
    return `<!doctype html><html lang="${sprache(req)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark">
<title>${esc(t.titel)}</title><link rel="icon" href="/web/favicon.ico"><link rel="apple-touch-icon" href="/web/apple-touch-icon.png"><link rel="manifest" href="/web/chat.webmanifest">
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#070d16;color:#e6edf7;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{display:grid;place-items:center;min-height:100vh;padding:16px}
.karte{width:100%;max-width:400px;background:#0e1726;border:1px solid #2f8cff;border-radius:16px;padding:24px 22px}
.kopf{display:flex;align-items:center;gap:12px;margin-bottom:14px}.kopf img{width:52px;height:52px;border-radius:12px}.kopf h1{font-size:1.25rem;margin:0}
p{color:#93a3bb;margin:0 0 14px}label{display:block;font-size:.86rem;color:#93a3bb;margin:10px 0 4px}
input{width:100%;padding:9px 12px;border-radius:10px;border:1px solid #22314d;background:#15213a;color:#e6edf7;font:inherit;outline:0}input:focus{border-color:#2f8cff}
button{margin-top:16px;width:100%;padding:9px 14px;border-radius:10px;border:1px solid #2f8cff;background:rgba(47,140,255,.16);color:#e6edf7;font:inherit;font-weight:600;cursor:pointer}
button:hover{background:rgba(47,140,255,.3)}.fehler{color:#ff8b8e;border:1px solid #e5484d;background:rgba(229,72,77,.12);border-radius:10px;padding:8px 12px;margin:0 0 12px}
.ok{color:#7ee2a8}.klein{font-size:.82rem;color:#93a3bb;margin-top:14px;text-align:center}a{color:#5aa5ff}
</style></head><body><div class="karte"><div class="kopf"><img src="/web/icon-192.png" alt=""><h1>${inhalt.titel ? esc(inhalt.titel) : esc(t.titel)}</h1></div>${inhalt.html}</div></body></html>`;
}

const fehler = f => (f ? `<div class="fehler">${esc(f)}</div>` : '');

function anmelden(req, { weiter = '/', fehler: f = '', name = '' } = {}) {
    const t = TX[sprache(req)];
    return rahmen(req, {
        titel: t.titel,
        html: `${fehler(f)}<form method="post" action="/anmelden"><input type="hidden" name="weiter" value="${esc(weiter)}">
<label>${esc(t.name)}</label><input name="name" autocomplete="username" required autofocus value="${esc(name)}">
<label>${esc(t.pw)}</label><input name="passwort" type="password" autocomplete="current-password" required>
<button>${esc(t.anmelden)}</button></form>`,
    });
}

function konto(req, { ziel, titel, text, fehler: f = '', werte = {}, aus = false }) {
    const t = TX[sprache(req)];
    if (aus) return rahmen(req, { titel, html: `<p>${esc(text)}</p>` });
    return rahmen(req, {
        titel,
        html: `<p>${esc(text)}</p>${fehler(f)}<form method="post" action="${esc(ziel)}">
<label>${esc(t.benutzer)}</label><input name="name" autocomplete="username" required pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{1,31}" value="${esc(werte.name)}">
<label>${esc(t.anzeige)}</label><input name="anzeige" maxlength="64" value="${esc(werte.anzeige)}">
<label>${esc(t.email)}</label><input name="email" type="email" value="${esc(werte.email)}">
<label>${esc(t.pw)}</label><input name="passwort" type="password" autocomplete="new-password" required minlength="8">
<label>${esc(t.pw2)}</label><input name="passwort2" type="password" autocomplete="new-password" required minlength="8">
<button>${esc(t.anlegen)}</button></form>`,
    });
}

function zugriff(req, { code, geraet, name, csrf, fertig = false }) {
    const t = TX[sprache(req)];
    if (fertig) return rahmen(req, { titel: t.zugriff, html: `<p class="ok">${esc(t.erlaubt)}</p>` });
    return rahmen(req, {
        titel: t.zugriff,
        html: `<p>${esc(t.zugriffText)}</p><p><b style="color:#e6edf7">${esc(String(geraet || '').replace(/ k:[0-9a-f]+$/, ''))}</b></p>
<form method="post" action="/login/v2/flow/${esc(code)}"><input type="hidden" name="csrf" value="${esc(csrf)}"><button>${esc(t.erlauben)}</button></form>
<div class="klein">${esc(t.angemeldetAls)} ${esc(name)} · <a href="/abmelden?weiter=${encodeURIComponent(`/login/v2/flow/${code}`)}">${esc(t.abmelden)}</a></div>`,
    });
}

module.exports = { rahmen, anmelden, konto, zugriff, TX, sprache, esc };
