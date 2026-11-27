// Fate Dice: pure logic, no SillyTavern or DOM. Covered by tests/fate-core.test.mjs.

const MAX_DICE = 100;
const MAX_SIDES = 1000000;

/** Dice offered in the settings, with what their spread looks like. */
export const DICE = {
    '3d6': 'колокол: середина почти в половине бросков',
    '2d9': 'треугольник: середина уже, крайности чаще',
    '1d18': 'ровный: каждое число одинаково часто',
};

/** off: no roll is bound; once: one turn, then off; every: every turn. */
export const MODES = ['off', 'once', 'every'];

/** "3d6" → { count: 3, sides: 6 }; null if it is not a sensible NdM. */
export function parseFormula(text) {
    const m = /^\s*(\d+)\s*d\s*(\d+)\s*$/i.exec(String(text ?? ''));
    if (!m) return null;
    const count = Number(m[1]);
    const sides = Number(m[2]);
    if (count < 1 || count > MAX_DICE || sides < 2 || sides > MAX_SIDES) return null;
    return { count, sides };
}

/** "2d9" → { min: 2, max: 18 }; null if it is not NdM. */
export function rangeOf(text) {
    const f = parseFormula(text);
    return f ? { min: f.count, max: f.count * f.sides } : null;
}

/** " 2D9 " → "2d9"; null if it is not NdM. */
export function formulaKey(text) {
    const f = parseFormula(text);
    return f ? `${f.count}d${f.sides}` : null;
}

/** Uniform integer in 1..sides. Rejection sampling: a plain modulo would favour low faces. */
function rollDie(sides, fill) {
    const range = 2 ** 32;
    const limit = range - (range % sides);
    const buf = new Uint32Array(1);
    do {
        fill(buf);
    } while (buf[0] >= limit);
    return (buf[0] % sides) + 1;
}

/** Rolls a parsed formula. `fill` is crypto.getRandomValues unless a test passes its own. */
export function roll({ count, sides }, fill = (buf) => crypto.getRandomValues(buf)) {
    let value = 0;
    for (let i = 0; i < count; i++) value += rollDie(sides, fill);
    return { value, max: count * sides };
}

/** A number typed in by hand, if it is a whole number inside the formula's range; else null. */
export function parseManual(text, formula) {
    const range = rangeOf(formula);
    const s = String(text ?? '').trim();
    if (!range || !/^\d+$/.test(s)) return null;
    const n = Number(s);
    return n >= range.min && n <= range.max ? n : null;
}

/** The text of {{fate_line}}: the template with {{fate}} and {{fate_max}}, empty without a roll. */
export function fateLine(template, fate) {
    if (!fate) return '';
    return String(template ?? '')
        .replace(/\{\{fate_max\}\}/gi, String(fate.max))
        .replace(/\{\{fate\}\}/gi, String(fate.value));
}

/** "Once" spends itself on the turn it was armed for. */
export function modeAfterSend(mode) {
    return mode === 'once' ? 'off' : mode;
}

/** The roll bound to a message, or null if it has none (or a broken one). */
export function turnFate(message) {
    const f = message?.extra?.fate;
    return f && Number.isInteger(f.value) && Number.isInteger(f.max) ? f : null;
}

/**
 * Requests that are not the model's reply to the player's turn: quiet ones (summaries,
 * Little Helper's variants) and impersonation (the model writing the player's turn).
 */
export function isBackground(type) {
    return type === 'quiet' || type === 'impersonate';
}

/** Index of the player's last turn the model can see (hidden ones are is_system); -1 if none. */
export function lastUserIndex(chat, before = chat?.length ?? 0) {
    for (let i = Math.min(before, chat?.length ?? 0) - 1; i >= 0; i--) {
        if (chat[i].is_user && !chat[i].is_system) return i;
    }
    return -1;
}

/** Version 1 settings → version 2: the armed/sticky pair becomes the default mode. */
export function migrateSettings(old) {
    const s = { ...old };
    if ('sticky' in s || 'armed' in s) {
        if (!('defaultMode' in s)) s.defaultMode = s.armed ? (s.sticky ? 'every' : 'once') : 'off';
        for (const key of ['armed', 'sticky', 'reroll', 'template', 'newline', 'rule', 'role']) delete s[key];
    }
    return s;
}
