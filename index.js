// Fate Dice: an honest outside roll for the player's turn, kept out of the chat text.
//
// A strip above the input shows the number for the turn being typed. It is rolled in
// advance, can be re-rolled or typed in by hand for free before sending, and can be hidden
// until the model has answered. On send the number is bound to that message
// (message.extra.fate), so swipes, regenerate and continue all read the same number; it
// changes only when the player changes it on purpose.
//
// The model gets it through the macros {{fate_line}}, {{fate}} and {{fate_max}}, which the
// player places in a preset prompt after the chat history. Nothing goes into the system
// prefix or into the history, so the prompt cache never breaks. Background requests
// (quiet ones such as summaries and Little Helper, and impersonation) get empty macros.

import {
    DICE, MODES, fateLine, formulaKey, isBackground, lastUserIndex, migrateSettings, modeAfterSend, parseFormula,
    parseManual, rangeOf, roll, turnFate,
} from './fate-core.js';

const MODULE = 'fate_dice';
const LOG = '[Fate Dice]';
const STRIP_ID = 'fate_strip';
const MODE_NAMES = { off: 'выключен', once: 'на этот ход', every: 'на каждый ход' };
// The strip sits above the input and has to fit one line on a phone: short words there,
// the full ones in the settings and in the tooltips.
const MODE_SHORT = { off: 'выкл', once: 'этот ход', every: 'каждый ход' };

const DEFAULTS = {
    enabled: true,
    formula: '2d9',
    lineTemplate: 'На этот ход у Отти выпало: {{fate}}.',
    defaultMode: 'off',
    defaultHidden: false,
    mode: 'off',               // the strip's mode now; set to defaultMode on every page load
    hidden: false,             // open or hidden roll now; set to defaultHidden on every page load
    pending: null,             // { value, max, formula, hidden }: the roll for the turn being typed
};

let settings = null;
let genType = null;            // type of the generation in progress, null outside one
let editing = null;            // 'pending' | 'turn' while a number is typed in by hand

const ctx = () => SillyTavern.getContext();

// ---------- rolls ----------

function formula() {
    return formulaKey(settings.formula) || DEFAULTS.formula;
}

function freshRoll(hidden = settings.hidden) {
    return { ...roll(parseFormula(formula())), formula: formula(), hidden };
}

/** A roll made for another dice is thrown away: its number may not fit the new range. */
function ensurePending() {
    if (settings.pending?.formula !== formula()) settings.pending = freshRoll();
}

function lastTurn() {
    const chat = ctx().chat;
    const index = lastUserIndex(chat);
    return index < 0 ? null : { index, message: chat[index], fate: turnFate(chat[index]) };
}

// ---------- macros ----------

/** The roll the model should see now: the player's last turn's, unless this is a background request. */
function activeFate() {
    if (!settings?.enabled || isBackground(genType) || window.__stkHelperBusy) return null;
    return lastTurn()?.fate || null;
}

function registerMacros() {
    const c = ctx();
    c.registerMacro('fate_line', () => {
        const line = fateLine(settings.lineTemplate, activeFate());
        return line.includes('{{') ? c.substituteParams(line) : line;
    }, 'Fate Dice: строка с броском последнего хода игрока или пусто');
    c.registerMacro('fate', () => String(activeFate()?.value ?? ''), 'Fate Dice: бросок последнего хода игрока или пусто');
    c.registerMacro('fate_max', () => {
        if (!settings?.enabled) return '';
        return String(activeFate()?.max ?? rangeOf(formula()).max);
    }, 'Fate Dice: верх диапазона кубика');
}

// ---------- turns ----------

/** On send the strip's roll is bound to the new message; the text of the message stays as typed. */
async function onMessageSent(id) {
    const c = ctx();
    const n = Number(id);
    const mes = c.chat?.[n];
    // `/send at=` puts a message into the past: that one gets nothing.
    if (!settings.enabled || settings.mode === 'off' || !mes?.is_user || n !== c.chat.length - 1) return;
    ensurePending();
    mes.extra = mes.extra || {};
    mes.extra.fate = { ...settings.pending };
    settings.mode = modeAfterSend(settings.mode);
    settings.pending = freshRoll();
    c.saveSettingsDebounced();
    await c.saveChat();
    render();
}

/** A hidden roll is revealed once the model has answered the turn it belongs to. */
async function onReceived(id, type) {
    if (isBackground(type)) return;
    const turn = lastTurn();
    if (turn?.fate?.hidden && turn.index < Number(id)) {
        turn.fate.hidden = false;
        await ctx().saveChat();
    }
    render();
}

async function saveTurn(turn, fate) {
    turn.message.extra = turn.message.extra || {};
    if (fate) turn.message.extra.fate = fate;
    else delete turn.message.extra.fate;
    await ctx().saveChat();
    render();
}

// ---------- strip ----------

function numberHtml(fate, act, title) {
    if (editing === act) {
        const range = rangeOf(fate?.formula || formula());
        return `<input class="fate-input text_pole" type="number" inputmode="numeric" min="${range.min}" max="${range.max}"
            value="${fate && !fate.hidden ? fate.value : ''}" data-edit="${act}">`;
    }
    return `<span class="fate-num" data-act="edit-${act}" title="${title}">${fate.hidden ? '?' : fate.value}</span>`
        + `<span class="fate-max">/${fate.max}</span>`;
}

function turnHtml() {
    const turn = lastTurn();
    if (!turn) return '';
    if (!turn.fate) {
        return `<span class="fate-last" title="Прошлый ход без броска">прошлый: —
            <button class="fate-btn fa-solid fa-rotate" data-act="reroll-turn" title="Бросить для отправленного хода"></button></span>`;
    }
    return `<span class="fate-last" title="Бросок прошлого хода">прошлый: ${numberHtml(turn.fate, 'turn',
        turn.fate.hidden ? 'Скрыто до ответа. Нажми, чтобы ввести своё число' : 'Нажми, чтобы ввести своё число')}
        <button class="fate-btn fa-solid fa-rotate" data-act="reroll-turn" title="Перебросить для отправленного хода (потом свайпни)"></button>
        <button class="fate-btn fa-solid fa-xmark" data-act="clear-turn" title="Убрать бросок с отправленного хода"></button></span>`;
}

function render() {
    const strip = document.getElementById(STRIP_ID);
    if (!strip || !settings) return;
    strip.hidden = !settings.enabled;
    if (!settings.enabled) return;
    ensurePending();
    const p = settings.pending;
    strip.classList.toggle('fate-off', settings.mode === 'off');
    strip.innerHTML = `
        <span class="fate-now">
            <span class="fa-solid fa-dice fate-icon"></span>
            ${numberHtml(p, 'pending', p.hidden
                ? 'Скрытый бросок: число узнаешь после ответа. Нажми, чтобы ввести своё'
                : 'Число для хода, который ты набираешь. Нажми, чтобы ввести своё')}
            <button class="fate-btn fa-solid fa-rotate" data-act="reroll" title="Перебросить"></button>
        </span>
        <select class="fate-mode text_pole" title="Режим кубика: ${MODE_NAMES[settings.mode]}">
            ${MODES.map((m) => `<option value="${m}" title="${MODE_NAMES[m]}" ${m === settings.mode ? 'selected' : ''}>${MODE_SHORT[m]}</option>`).join('')}
        </select>
        <button class="fate-btn fa-solid ${settings.hidden ? 'fa-eye-slash' : 'fa-eye'}" data-act="hidden"
            title="${settings.hidden ? 'Скрытый бросок: число видно после ответа' : 'Открытый бросок'}"></button>
        ${turnHtml()}`;
    const input = strip.querySelector('.fate-input');
    if (input) {
        input.focus();
        input.select();
    }
}

function setMode(mode) {
    settings.mode = MODES.includes(mode) ? mode : 'off';
    ctx().saveSettingsDebounced();
    render();
}

function rerollPending() {
    settings.pending = freshRoll();
    ctx().saveSettingsDebounced();
    render();
}

/** A number typed in by hand is no secret any more. */
function setPending(value) {
    settings.pending = { value, max: rangeOf(formula()).max, formula: formula(), hidden: false };
    ctx().saveSettingsDebounced();
    render();
}

function commitEdit(kind, text) {
    editing = null;
    const turn = kind === 'turn' ? lastTurn() : null;
    const f = turn?.fate?.formula && formulaKey(turn.fate.formula) ? turn.fate.formula : formula();
    const value = parseManual(text, f);
    if (String(text).trim() === '') return render();
    if (value === null) {
        const range = rangeOf(f);
        toastr.warning(`Нужно целое число от ${range.min} до ${range.max}.`, 'Fate Dice');
        return render();
    }
    if (kind === 'pending') return setPending(value);
    if (turn) return saveTurn(turn, { value, max: rangeOf(f).max, formula: f, hidden: false });
}

function onStripClick(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const off = settings.mode === 'off';
    if (act === 'reroll' && !off) rerollPending();
    else if (act === 'edit-pending' && !off) { editing = 'pending'; render(); }
    else if (act === 'hidden') {
        settings.hidden = !settings.hidden;
        // A number already seen is no secret: going hidden rolls a new one.
        settings.pending = settings.hidden ? freshRoll(true) : { ...settings.pending, hidden: false };
        ctx().saveSettingsDebounced();
        render();
    } else if (act === 'reroll-turn') {
        const turn = lastTurn();
        if (turn) saveTurn(turn, freshRoll());
    } else if (act === 'edit-turn') { editing = 'turn'; render(); }
    else if (act === 'clear-turn') {
        const turn = lastTurn();
        if (turn) saveTurn(turn, null);
    }
}

function addStrip() {
    document.getElementById(STRIP_ID)?.remove();
    const strip = document.createElement('div');
    strip.id = STRIP_ID;
    document.getElementById('nonQRFormItems').before(strip);
    strip.addEventListener('click', onStripClick);
    strip.addEventListener('change', (e) => {
        if (e.target.classList.contains('fate-mode')) setMode(e.target.value);
    });
    strip.addEventListener('keydown', (e) => {
        if (!e.target.classList.contains('fate-input')) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            commitEdit(e.target.dataset.edit, e.target.value);
        } else if (e.key === 'Escape') {
            editing = null;
            render();
        }
    });
    strip.addEventListener('focusout', (e) => {
        if (e.target.classList.contains('fate-input') && editing) commitEdit(e.target.dataset.edit, e.target.value);
    });
    render();
}

// ---------- /fate ----------

function onFateCommand(_args, value) {
    if (!settings.enabled) {
        toastr.warning('Fate Dice выключен в настройках.');
        return '';
    }
    const arg = String(value ?? '').trim().toLowerCase();
    if (!arg) rerollPending();
    else if (arg === 'off') setMode('off');
    else if (arg === 'on') setMode(settings.defaultMode !== 'off' ? settings.defaultMode : 'every');
    else {
        const n = parseManual(arg, formula());
        if (n === null) {
            const range = rangeOf(formula());
            toastr.warning(`/fate: нужно число от ${range.min} до ${range.max}, on или off.`);
            return '';
        }
        setPending(n);
    }
    return settings.pending.hidden ? '' : String(settings.pending.value);
}

function registerCommand() {
    const c = ctx();
    c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
        name: 'fate',
        callback: onFateCommand,
        unnamedArgumentList: [
            c.SlashCommandArgument.fromProps({
                description: 'пусто — перебросить; число — поставить его; on / off — включить или выключить кубик',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
        ],
        returns: 'число в окошке кубика; пусто при скрытом броске',
        helpString: 'Fate Dice: перебросить кубик для хода, который набираешь, поставить своё число или включить/выключить кубик.',
    }));
}

// ---------- settings ----------

function loadSettings() {
    const root = ctx().extensionSettings;
    root[MODULE] = Object.assign({}, DEFAULTS, migrateSettings(root[MODULE] || {}));
    settings = root[MODULE];
    if (!MODES.includes(settings.defaultMode)) settings.defaultMode = DEFAULTS.defaultMode;
    settings.mode = settings.defaultMode;
    settings.hidden = !!settings.defaultHidden;
    // A roll saved open is no secret, and one saved hidden must not be shown: roll again.
    if (settings.pending && !!settings.pending.hidden !== settings.hidden) settings.pending = freshRoll();
    ctx().saveSettingsDebounced();
}

function addSettingsPanel() {
    const presets = Object.entries(DICE).map(([key, note]) => `<option value="${key}">${key} — ${note}</option>`).join('');
    const html = `
    <div class="fate-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>🎲 Fate Dice</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label"><input type="checkbox" id="fate_enabled"> Включено</label>
                <label for="fate_dice_pick">Кубик</label>
                <select id="fate_dice_pick" class="text_pole">${presets}<option value="custom">свой (NdM)…</option></select>
                <input type="text" id="fate_formula" class="text_pole" spellcheck="false" placeholder="например 4d6">
                <small id="fate_formula_hint" class="fate-hint">Нужен вид NdM, например 3d6. Пока формула неверна, бросается ${DEFAULTS.formula}.</small>
                <label for="fate_line_template">Строка для <code>{{fate_line}}</code>: <code>{{fate}}</code> — число, <code>{{fate_max}}</code> — верх диапазона</label>
                <input type="text" id="fate_line_template" class="text_pole" spellcheck="false">
                <label for="fate_default_mode">Режим при открытии Таверны</label>
                <select id="fate_default_mode" class="text_pole">
                    ${MODES.map((m) => `<option value="${m}">${MODE_NAMES[m]}</option>`).join('')}
                </select>
                <label class="checkbox_label"><input type="checkbox" id="fate_default_hidden"> Скрытый бросок при открытии Таверны</label>
                <small>Поставь <code>{{fate_line}}</code> в промпт пресета после истории чата. Он раскрывается в строку с броском последнего хода игрока, если бросок есть, иначе в пустоту. В текст сообщений расширение ничего не пишет.</small>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);

    const drawFormula = () => {
        const key = formulaKey(settings.formula);
        $('#fate_dice_pick').val(DICE[key] ? key : 'custom');
        $('#fate_formula').toggle(!DICE[key]);
        $('#fate_formula_hint').toggle(!key);
    };
    const changed = () => {
        ctx().saveSettingsDebounced();
        drawFormula();
        render();
    };
    $('#fate_enabled').prop('checked', settings.enabled).on('input', function () {
        settings.enabled = this.checked;
        changed();
    });
    $('#fate_dice_pick').on('change', function () {
        const v = String($(this).val());
        if (v !== 'custom') settings.formula = v;
        else if (DICE[formulaKey(settings.formula)]) settings.formula = '';
        $('#fate_formula').val(settings.formula);
        changed();
        if (v === 'custom') $('#fate_formula').trigger('focus');
    });
    $('#fate_formula').val(settings.formula).on('input', function () {
        settings.formula = String($(this).val());
        ctx().saveSettingsDebounced();
        $('#fate_formula_hint').toggle(!formulaKey(settings.formula));
        render();
    });
    $('#fate_line_template').val(settings.lineTemplate).on('input', function () {
        settings.lineTemplate = String($(this).val());
        changed();
    });
    $('#fate_default_mode').val(settings.defaultMode).on('change', function () {
        settings.defaultMode = String($(this).val());
        changed();
    });
    $('#fate_default_hidden').prop('checked', settings.defaultHidden).on('input', function () {
        settings.defaultHidden = this.checked;
        changed();
    });
    drawFormula();
}

// ---------- start ----------

jQuery(() => {
    loadSettings();
    addSettingsPanel();
    addStrip();
    registerMacros();
    registerCommand();

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.GENERATION_STARTED, (type) => { genType = type; });
    eventSource.on(eventTypes.GENERATION_ENDED, () => { genType = null; });
    eventSource.on(eventTypes.GENERATION_STOPPED, () => { genType = null; });
    eventSource.on(eventTypes.MESSAGE_SENT, onMessageSent);
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onReceived);
    for (const ev of ['CHAT_CHANGED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED']) {
        if (eventTypes[ev]) eventSource.on(eventTypes[ev], render);
    }
    console.log(`${LOG} загружен.`);
});
