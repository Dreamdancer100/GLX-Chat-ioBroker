'use strict';
/**
 * Timer helper: uses the adapter timers (this.setTimeout / this.setInterval) so that
 * js-controller cleans them up on unload. Falls back to the Node.js timers only when no
 * adapter is bound (unit tests) or the adapter refuses new timers while stopping.
 */
let adapter = null;

module.exports = {
    /** @param {object|null} a ioBroker adapter instance */
    bind(a) {
        adapter = a || null;
    },
    timeout(fn, ms, ...args) {
        const id = adapter ? adapter.setTimeout(fn, ms, ...args) : undefined;
        return id !== undefined && id !== null ? id : globalThis.setTimeout(fn, ms, ...args);
    },
    clear(id) {
        if (id === undefined || id === null) return;
        if (adapter) adapter.clearTimeout(id);
        globalThis.clearTimeout(id);
    },
    interval(fn, ms, ...args) {
        const id = adapter ? adapter.setInterval(fn, ms, ...args) : undefined;
        return id !== undefined && id !== null ? id : globalThis.setInterval(fn, ms, ...args);
    },
    clearInt(id) {
        if (id === undefined || id === null) return;
        if (adapter) adapter.clearInterval(id);
        globalThis.clearInterval(id);
    },
    /** Promise that resolves after ms milliseconds. */
    warte(ms) {
        return new Promise(r => module.exports.timeout(r, ms));
    },
};
