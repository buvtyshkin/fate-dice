import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, roll, buildNote, renderRule, findFate, appendNote, lastUserMessage, lastUserIndex, setFate, sameFate, diceScale, scaleText, evenBands, bandShares } from '../fate-core.js';

const fixed = (...values) => {
    let i = 0;
    return (buf) => { buf[0] = values[i++]; };
};

test('parseFormula accepts NdM and refuses the rest', () => {
    assert.deepEqual(parseFormula('3d6'), { count: 3, sides: 6 });
    assert.deepEqual(parseFormula(' 2 D 20 '), { count: 2, sides: 20 });
    for (const bad of ['', 'd6', '3d', '3d6+1', '0d6', '3d1', '101d6', 'abc', null]) {
        assert.equal(parseFormula(bad), null, String(bad));
    }
});

test('roll stays in range and reports the maximum', () => {
    const f = parseFormula('3d6');
    for (let i = 0; i < 2000; i++) {
        const { value, max } = roll(f);
        assert.equal(max, 18);
        assert.ok(value >= 3 && value <= 18, String(value));
    }
});

test('roll uses every face of a die about equally', () => {
    const counts = new Array(7).fill(0);
    const f = { count: 1, sides: 6 };
    const n = 60000;
    for (let i = 0; i < n; i++) counts[roll(f).value]++;
    for (let face = 1; face <= 6; face++) {
        assert.ok(Math.abs(counts[face] - n / 6) < 600, `face ${face}: ${counts[face]}`);
    }
});

test('roll rejects raw values from the biased tail', () => {
    // 2^32 % 6 = 4, so the top four raw values must be thrown away.
    const top = 2 ** 32 - 1;
    assert.deepEqual(roll({ count: 1, sides: 6 }, fixed(top, 7)), { value: 2, max: 6 });
    assert.deepEqual(roll({ count: 2, sides: 6 }, fixed(0, 5)), { value: 7, max: 12 });
});

test('buildNote fills both macros', () => {
    assert.equal(buildNote('[🎲 Судьба: {{fate}}/{{fate_max}}]', { value: 12, max: 18 }), '[🎲 Судьба: 12/18]');
});

test('renderRule fills every occurrence and leaves other macros alone', () => {
    assert.equal(renderRule('{{user}}: {{fate}} из {{FATE_MAX}}, снова {{fate}}', { value: 1, max: 18 }), '{{user}}: 1 из 18, снова 1');
});

test('findFate reads a mark, edited or not', () => {
    assert.deepEqual(findFate('Иду.\n[🎲 Судьба: 12/18]'), { value: 12, max: 18 });
    assert.deepEqual(findFate('[🎲 1/18]'), { value: 1, max: 18 });
    assert.deepEqual(findFate('[🎲 Судьба: 7 / 20]'), { value: 7, max: 20 });
    assert.deepEqual(findFate('[🎲 d100: 99/100]'), { value: 99, max: 100 });
});

test('findFate ignores text that only looks like a mark', () => {
    for (const text of ['', null, 'Иду 12/18', '[Судьба: 12/18]', '[🎲 Судьба: 12]', '[🎲 Судьба]', '🎲 12/18']) {
        assert.equal(findFate(text), null, String(text));
    }
});

test('findFate takes the last mark and gives the same answer twice', () => {
    const text = '[🎲 3/18] потом [🎲 16/18]';
    assert.deepEqual(findFate(text), { value: 16, max: 18 });
    assert.deepEqual(findFate(text), { value: 16, max: 18 });
});

test('appendNote places the note', () => {
    assert.equal(appendNote('Иду.', '[n]'), 'Иду.\n[n]');
    assert.equal(appendNote('Иду.\n\n', '[n]'), 'Иду.\n[n]');
    assert.equal(appendNote('Иду.', '[n]', false), 'Иду. [n]');
    assert.equal(appendNote('', '[n]'), '[n]');
});

test('a note built from the default template is found again', () => {
    const note = buildNote('[🎲 Судьба: {{fate}}/{{fate_max}}]', { value: 9, max: 18 });
    assert.deepEqual(findFate(appendNote('Иду.', note)), { value: 9, max: 18 });
});

test('lastUserMessage skips the character and hidden messages', () => {
    const a = { is_user: true, is_system: false, mes: 'a' };
    const hidden = { is_user: true, is_system: true, mes: 'hidden' };
    const reply = { is_user: false, is_system: false, mes: 'reply' };
    assert.equal(lastUserMessage([a, hidden, reply]), a);
    assert.equal(lastUserMessage([reply]), null);
    assert.equal(lastUserMessage([]), null);
    assert.equal(lastUserMessage(undefined), null);
});

test('setFate rewrites the numbers of the last mark only', () => {
    const text = 'Старый [🎲 Судьба: 4/18] ход.\nНовый ход.\n[🎲 Судьба: 9/18]';
    assert.equal(setFate(text, { value: 15, max: 18 }), 'Старый [🎲 Судьба: 4/18] ход.\nНовый ход.\n[🎲 Судьба: 15/18]');
    assert.equal(setFate('[🎲 удача 3 / 20]', { value: 17, max: 20 }), '[🎲 удача 17 / 20]');
    assert.equal(setFate('без пометки', { value: 1, max: 6 }), 'без пометки');
    assert.deepEqual(findFate(setFate('[🎲 Судьба: 12/18]', { value: 5, max: 18 })), { value: 5, max: 18 });
});

test('sameFate compares value and maximum', () => {
    assert.equal(sameFate({ value: 3, max: 18 }, { value: 3, max: 18 }), true);
    assert.equal(sameFate({ value: 3, max: 18 }, { value: 4, max: 18 }), false);
    assert.equal(sameFate(null, { value: 3, max: 18 }), false);
});

test('lastUserIndex skips hidden turns and can look before a given message', () => {
    const chat = [
        { is_user: true, mes: 'a' },
        { is_user: false, mes: 'b' },
        { is_user: true, is_system: true, mes: 'hidden' },
        { is_user: true, mes: 'c' },
        { is_user: false, mes: 'd' },
    ];
    assert.equal(lastUserIndex(chat), 3);
    assert.equal(lastUserIndex(chat, 3), 0);
    assert.equal(lastUserIndex([]), -1);
    assert.equal(lastUserMessage(chat).mes, 'c');
});

test('diceScale gives each offered dice its own scale', () => {
    assert.equal(scaleText(diceScale('2d9')), '2–5 — тяжело, 6–8 — плохо, 9–11 — обычная жизнь с шероховатостью, 12–14 — хорошо, 15–18 — большая удача');
    assert.equal(scaleText(diceScale('3d6')), '3–5 — тяжело, 6–8 — плохо, 9–12 — обычная жизнь с шероховатостью, 13–15 — хорошо, 16–18 — редкая удача');
    assert.equal(scaleText(diceScale(' 1D18 ')), '1–3 — тяжело, 4–7 — плохо, 8–11 — обычная жизнь с шероховатостью, 12–15 — хорошо, 16–18 — большая удача');
    assert.equal(diceScale('2d9').dice, '2d9, от 2 до 18');
    assert.equal(diceScale('bad'), null);
});

test('evenBands covers the range without gaps, extra numbers in the middle', () => {
    assert.deepEqual(evenBands(1, 20), [[1, 4], [5, 8], [9, 12], [13, 16], [17, 20]]);
    assert.deepEqual(evenBands(1, 18), [[1, 3], [4, 7], [8, 11], [12, 15], [16, 18]]);
    assert.deepEqual(evenBands(1, 2), [null, [1, 1], [2, 2], null, null]);
    assert.equal(scaleText(diceScale('1d2')), '1 — плохо, 2 — обычная жизнь с шероховатостью');
});

test('bandShares matches the exact odds of each dice', () => {
    assert.deepEqual(bandShares('3d6'), [5, 21, 48, 21, 5]);
    assert.deepEqual(bandShares('2d9'), [12, 22, 31, 22, 12]);
    assert.deepEqual(bandShares('1d18'), [17, 22, 22, 22, 17]);
    assert.equal(bandShares('100d100'), null);
});

test('renderRule fills the dice and the scale for the chosen formula', () => {
    const rule = 'Бросок {{fate}}/{{fate_max}} ({{fate_dice}}). {{fate_scale}}.';
    assert.equal(renderRule(rule, { value: 7, max: 18 }, '1d18'),
        'Бросок 7/18 (1d18, от 1 до 18). 1–3 — тяжело, 4–7 — плохо, 8–11 — обычная жизнь с шероховатостью, 12–15 — хорошо, 16–18 — большая удача.');
});
