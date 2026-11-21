// Fate Dice: pure logic, no SillyTavern or DOM. Covered by tests/fate-core.test.mjs.

// Any numbers pass, so a hand-edited mark keeps working.
const FATE_RE = /\[🎲[^\]]*?(\d+)\s*\/\s*(\d+)\]/g;

const MAX_DICE = 100;
const MAX_SIDES = 1000000;

/** "3d6" → { count: 3, sides: 6 }; null if it is not a sensible NdM. */
export function parseFormula(text) {
    const m = /^\s*(\d+)\s*d\s*(\d+)\s*$/i.exec(String(text ?? ''));
    if (!m) return null;
    const count = Number(m[1]);
    const sides = Number(m[2]);
    if (count < 1 || count > MAX_DICE || sides < 2 || sides > MAX_SIDES) return null;
    return { count, sides };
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

function fillMacros(text, { value, max }) {
    return String(text ?? '')
        .replace(/\{\{fate_max\}\}/gi, String(max))
        .replace(/\{\{fate\}\}/gi, String(value));
}

export const buildNote = fillMacros;

// ---------- dice and their scales ----------

const LABELS = ['тяжело', 'плохо', 'обычная жизнь с шероховатостью', 'хорошо', 'большая удача'];

/**
 * The dice the panel offers, each with its five bands. 3d6 keeps its original scale with
 * the wide middle, 2d9 narrows it, 1d18 is flat and split almost evenly.
 */
export const DICE = {
    '3d6': { bands: [[3, 5], [6, 8], [9, 12], [13, 15], [16, 18]], top: 'редкая удача' },
    '2d9': { bands: [[2, 5], [6, 8], [9, 11], [12, 14], [15, 18]] },
    '1d18': { bands: [[1, 3], [4, 7], [8, 11], [12, 15], [16, 18]] },
};

/** Five bands of near-equal width over min..max, extra numbers to the middle first. */
export function evenBands(min, max) {
    const size = max - min + 1;
    const widths = Array(5).fill(Math.floor(size / 5));
    for (const i of [2, 1, 3, 0, 4].slice(0, size % 5)) widths[i]++;
    const bands = [];
    let from = min;
    for (const w of widths) {
        bands.push(w ? [from, from + w - 1] : null);
        from += w;
    }
    return bands;
}

/** "2d9" → { key, dice: "2d9, от 2 до 18", bands: [{ from, to, label }] }; null if not NdM. */
export function diceScale(formulaText) {
    const f = parseFormula(formulaText);
    if (!f) return null;
    const key = `${f.count}d${f.sides}`;
    const preset = DICE[key];
    const raw = preset ? preset.bands : evenBands(f.count, f.count * f.sides);
    const bands = raw
        .map((b, i) => b && { from: b[0], to: b[1], label: i === 4 && preset?.top ? preset.top : LABELS[i] })
        .filter(Boolean);
    return { key, dice: `${key}, от ${f.count} до ${f.count * f.sides}`, bands };
}

export function scaleText(scale) {
    return scale.bands.map((b) => `${b.from === b.to ? b.from : `${b.from}–${b.to}`} — ${b.label}`).join(', ');
}

/** Exact chance of each band in percent; only for small dice like the presets. */
export function bandShares(formulaText) {
    const f = parseFormula(formulaText);
    const scale = diceScale(formulaText);
    if (!f || !scale || f.count * f.sides > 2000) return null;
    let dist = new Map([[0, 1]]);
    for (let i = 0; i < f.count; i++) {
        const next = new Map();
        for (const [sum, p] of dist) {
            for (let face = 1; face <= f.sides; face++) next.set(sum + face, (next.get(sum + face) || 0) + p / f.sides);
        }
        dist = next;
    }
    return scale.bands.map((b) => {
        let p = 0;
        for (let v = b.from; v <= b.to; v++) p += dist.get(v) || 0;
        return Math.round(p * 100);
    });
}

/** The rule with {{fate}}, {{fate_max}}, {{fate_dice}} and {{fate_scale}} filled in. */
export function renderRule(text, fate, formulaText) {
    const scale = diceScale(formulaText);
    return fillMacros(text, fate)
        .replace(/\{\{fate_dice\}\}/gi, scale ? scale.dice : '')
        .replace(/\{\{fate_scale\}\}/gi, scale ? scaleText(scale) : '');
}

/** The last fate mark in a text as { value, max }, or null. */
export function findFate(text) {
    let last = null;
    for (const m of String(text ?? '').matchAll(FATE_RE)) last = m;
    return last ? { value: Number(last[1]), max: Number(last[2]) } : null;
}

/** Puts a roll into the last fate mark of a text; the rest of the mark stays as written. */
export function setFate(text, { value, max }) {
    const s = String(text ?? '');
    let last = null;
    for (const m of s.matchAll(FATE_RE)) last = m;
    if (!last) return s;
    const mark = last[0].replace(/(\d+)(\s*\/\s*)(\d+)\]$/, `${value}$2${max}]`);
    return s.slice(0, last.index) + mark + s.slice(last.index + last[0].length);
}

export function sameFate(a, b) {
    return !!a && !!b && a.value === b.value && a.max === b.max;
}

export function appendNote(text, note, newline = true) {
    const base = String(text ?? '').replace(/\s+$/, '');
    if (!base) return note;
    return base + (newline ? '\n' : ' ') + note;
}

/** The player's last turn the model can see: hidden messages are flagged is_system. */
export function lastUserMessage(chat) {
    const i = lastUserIndex(chat);
    return i < 0 ? null : chat[i];
}

/** Index of that turn, looking only before `before`; -1 if there is none. */
export function lastUserIndex(chat, before = chat?.length ?? 0) {
    for (let i = Math.min(before, chat?.length ?? 0) - 1; i >= 0; i--) {
        if (chat[i].is_user && !chat[i].is_system) return i;
    }
    return -1;
}
