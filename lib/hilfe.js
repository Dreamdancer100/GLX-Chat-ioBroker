'use strict';
/** Beschreibung aller sendTo-Befehle (sendTo('glx-chat.0', 'help', {})) für Skripte und KI-Agenten. */
const HELP = {
    help: 'GLX Chat: ioBroker <-> Chat der GLX Cloud. Alle Befehle per sendTo("glx-chat.0", <befehl>, <nachricht>).',
    commands: {
        send: {
            write: true,
            desc: 'Nachricht senden. Text oder Objekt {text, user ("Name1,Name2" oder "@benutzer"), chatId, parse_mode ("HTML"|"Markdown"), disable_notification, reply_markup ({inline_keyboard:[[{text,callback_data|url,icon}]]} oder {keyboard:[["A","B"]], resize_keyboard, one_time_keyboard}), photo|video|audio|voice|document|animation|sticker (Pfad, URL, data:-URL, iobfile://, iobstate://, iobobject://), location {latitude, longitude}, venue, contact, mediaGroup [{media, caption}], chatAction ("typing")}. Antwort: Anzahl Empfänger.',
        },
        ask: {
            write: true,
            desc: 'Wie send, Antwort (Button oder nächster Text) kommt im Callback als {data, user, userId, chatId, messageId}; nach Zeitlimit "__timeout__". Option timeout (Sekunden).',
        },
        editMessageText: {
            write: true,
            desc: '{chatId, messageId ("last" = letzte Bot-Nachricht), text, parse_mode, reply_markup}',
        },
        editMessageCaption: { write: true, desc: '{chatId, messageId, caption}' },
        editMessageMedia: { write: true, desc: '{chatId, messageId, media:{type, media, caption}}' },
        editMessageReplyMarkup: { write: true, desc: '{chatId, messageId, reply_markup}' },
        deleteMessage: { write: true, desc: '{chatId, messageId}' },
        pinChatMessage: { write: true, desc: '{chatId, messageId}' },
        unpinChatMessage: { write: true, desc: '{chatId, messageId?}' },
        answerCallbackQuery: {
            write: true,
            desc: '{text, showAlert, user?} beantwortet den letzten Button-Klick (kleiner Hinweis oder Popup)',
        },
        getUsers: { write: false, desc: 'Liste der bekannten Benutzer' },
        getChats: { write: false, desc: 'Liste der bekannten Chats und Gruppen' },
        deleteUser: { write: true, desc: '{id} Benutzer aus der Liste entfernen' },
        setChatMenu: {
            write: true,
            desc: 'Menü auf dem Server setzen {user|users|chat_ids, menu:{start, pages:{Name:{text, rows:[[{text, icon, goto|action, value}]]}}}} (nutzt GLX Chat Menü)',
        },
        openChatMenu: { write: true, desc: '{user, page?, text?} Menü beim Benutzer öffnen' },
        setMenuValues: { write: true, desc: '{values:{schluessel:text}} Werte für Platzhalter {v:schluessel}' },
        answerMenuAction: { write: true, desc: '{id, text, parse_mode, goto_page}' },
        deleteChatMenu: { write: true, desc: '{user?}' },
        getChatMenu: { write: false, desc: '{user}' },
        test: { write: false, desc: '{url, botKey} Verbindung zur Cloud prüfen' },
    },
    states: {
        'communicate.request': '[Name]Text der letzten Nachricht bzw. Button-Daten',
        'communicate.response': 'Schreiben = senden (Text, "@name Text" oder JSON wie bei send)',
        'communicate.responseSilent': 'wie response, ohne Ton',
        'communicate.responseJson': 'JSON wie bei send',
        'communicate.menuAction': 'Letzte Menü-Aktion vom Server (für GLX Chat Menü)',
    },
};
module.exports = { HELP };
