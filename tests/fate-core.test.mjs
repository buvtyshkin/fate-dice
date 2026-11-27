import test from 'node:test';
import assert from 'node:assert/strict';
import {
    parseFormula, rangeOf, formulaKey, roll, parseManual, fateLine, modeAfterSend, turnFate, isBackground,
    lastUserIndex, migrateSettings, DICE,
} from '../fate-core.js';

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

test('rangeOf and formulaKey', () => {
    assert.deepEqual(rangeOf('2d9'), { min: 2, max: 18 });
    assert.deepEqual(rangeOf('1d18'), { min: 1, max: 18 });
    assert.equal(rangeOf('x'), null);
    assert.equal(formulaKey(' 1D18 '), '1d18');
    assert.equal(formulaKey('nope'), null);
    for (const key of Object.keys(DICE)) assert.equal(formulaKey(key), key);
});

test('roll stays in range and reports the maximum', () => {
    for (const key of Object.keys(DICE)) {
        const f = parseFormula(key);
        const { min, max } = rangeOf(key);
        for (let i = 0; i < 2000; i++) {
            const r = roll(f);
            assert.ok(r.value >= min && r.value <= max, `${key}: ${r.value}`);
            assert.equal(r.max, max);
        }
    }
});

test('roll rejects values that would bias low faces', () => {
    // 2^32 % 6 = 4, so the top 4 values of the range are rejected and drawn again.
    const top = 2 ** 32 - 1;
    assert.deepEqual(roll({ count: 1, sides: 6 }, fixed(top, 5)), { value: 6, max: 6 });
});

test('parseManual takes whole numbers inside the range only', () => {
    assert.equal(parseManual('3', '1d18'), 3);
    assert.equal(parseManual(' 18 ', '2d9'), 18);
    assert.equal(parseManual('1', '2d9'), null);
    assert.equal(parseManual('19', '1d18'), null);
    for (const bad of ['', '3.5', '-2', 'три', null]) assert.equal(parseManual(bad, '1d18'), null, String(bad));
});

test('fateLine fills the template and is empty without a roll', () => {
    assert.equal(fateLine('На этот ход у Отти выпало: {{fate}}.', { value: 3, max: 18 }), 'На этот ход у Отти выпало: 3.');
    assert.equal(fateLine('{{fate}} из {{FATE_MAX}}', { value: 16, max: 18 }), '16 из 18');
    assert.equal(fateLine('На этот ход: {{fate}}.', null), '');
});

test('modeAfterSend spends "once" and keeps the rest', () => {
    assert.equal(modeAfterSend('once'), 'off');
    assert.equal(modeAfterSend('every'), 'every');
    assert.equal(modeAfterSend('off'), 'off');
});

test('turnFate reads a well-formed roll from message.extra only', () => {
    assert.deepEqual(turnFate({ extra: { fate: { value: 7, max: 18, hidden: false } } }), { value: 7, max: 18, hidden: false });
    assert.equal(turnFate({ mes: 'Ход\n[🎲 Судьба: 7/18]', extra: {} }), null);
    assert.equal(turnFate({ extra: { fate: { value: '7', max: 18 } } }), null);
    assert.equal(turnFate(null), null);
});

test('isBackground: quiet requests and impersonation get no roll', () => {
    assert.equal(isBackground('quiet'), true);
    assert.equal(isBackground('impersonate'), true);
    for (const t of ['normal', 'swipe', 'regenerate', 'continue', null]) assert.equal(isBackground(t), false, String(t));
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
});

test('migrateSettings turns the version 1 armed/sticky pair into a default mode and drops old keys', () => {
    const v1 = { enabled: true, armed: true, sticky: true, reroll: true, formula: '1d18', template: 'x', newline: true, rule: 'r', role: 'system' };
    assert.deepEqual(migrateSettings(v1), { enabled: true, formula: '1d18', defaultMode: 'every' });
    assert.equal(migrateSettings({ armed: true, sticky: false }).defaultMode, 'once');
    assert.equal(migrateSettings({ armed: false, sticky: true }).defaultMode, 'off');
    assert.deepEqual(migrateSettings({ formula: '2d9', defaultMode: 'once' }), { formula: '2d9', defaultMode: 'once' });
});
