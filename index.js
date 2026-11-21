// Fate Dice: an honest outside roll the player arms by hand, for one turn or until disarmed.
// The number goes into the player's message as a mark, so it is saved with the chat. A swipe
// keeps it, or rolls again if the player chose so; each reply remembers the roll it was
// written with, and swiping back to that reply puts its roll back into the mark.
// The rule that tells the model how to read it is injected at depth 0, only while the
// player's last turn carries a mark, so the cached prefix never changes.

import {
    appendNote, bandShares, buildNote, DICE, diceScale, findFate, lastUserIndex, lastUserMessage, parseFormula, renderRule,
    roll, sameFate, setFate,
} from './fate-core.js';

const MODULE = 'fate_dice';
const LOG = '[Fate Dice]';
const PROMPT_KEY = 'fate_dice';
const BUTTON_ID = 'fate_dice_button';
const MENU_ITEM_ID = 'fate_dice_menu_item';
const WAND_DOT_ID = 'fate_dice_wand_dot';
const RAIL_ID = 'stk_rail';                // Story Toolkit's side rail, if it is there
const IN_CHAT = 1;                         // extension_prompt_types.IN_CHAT
const ROLES = { system: 0, user: 1 };      // extension_prompt_roles
const SAMPLE = { value: 12, max: 18 };

// {{fate_dice}} and {{fate_scale}} follow the chosen dice (fate-core.js, DICE).
const DEFAULT_RULE = '🎲 В последнем ходе {{user}} стоит пометка броска судьбы — честное число, выпавшее до тебя ({{fate_dice}}). Ход {{user}} — заявка; бросок решает, как она легла. Это не умение — умение задаёт характер, — а удача: обстоятельства, люди, момент. {{fate_scale}}. Бросок окрашивает весь ответ: исход поступков, как приняли слова, настроение людей, ход событий. Форму выбирай свободно, силу не смягчай и не раздувай. Прошлые броски уже отыграны. Пометку в тексте не упоминай.';

// Earlier defaults with the scale written in, kept only to recognise untouched settings.
const RULE_2D9 = '🎲 В последнем ходе {{user}} стоит пометка броска судьбы — честное число, выпавшее до тебя (2d9, от 2 до 18). Ход {{user}} — заявка; бросок решает, как она легла. Это не умение — умение задаёт характер, — а удача: обстоятельства, люди, момент. 2–5 — тяжело, 6–8 — плохо, 9–11 — обычная жизнь с шероховатостью, 12–14 — хорошо, 15–18 — большая удача. Бросок окрашивает весь ответ: исход поступков, как приняли слова, настроение людей, ход событий. Форму выбирай свободно, силу не смягчай и не раздувай. Прошлые броски уже отыграны. Пометку в тексте не упоминай.';
const RULE_3D6 ='🎲 В последнем ходе {{user}} стоит пометка броска судьбы — честное число, выпавшее до тебя (3d6, от 3 до 18). Ход {{user}} — заявка; бросок решает, как она легла. Это не умение — умение задаёт характер, — а удача: обстоятельства, люди, момент. 3–5 — тяжело, 6–8 — плохо, 9–12 — обычная жизнь с шероховатостью, 13–15 — хорошо, 16–18 — редкая удача. Бросок окрашивает весь ответ: исход поступков, как приняли слова, настроение людей, ход событий. Форму выбирай свободно, силу не смягчай и не раздувай. Прошлые броски уже отыграны. Пометку в тексте не упоминай.';

const DEFAULTS = {
    enabled: true,
    armed: false,
    sticky: false,             // false: the button disarms after one message
    reroll: false,             // true: a new swipe or a regenerate rolls the turn again
    formula: '2d9',
    template: '[🎲 Судьба: {{fate}}/{{fate_max}}]',
    newline: true,             // the mark starts on its own line
    rule: DEFAULT_RULE,
    role: 'system',
};

let settings = null;

const ctx = () => SillyTavern.getContext();

// ---------- roll ----------

function rollNow() {
    return roll(parseFormula(settings.formula) || parseFormula(DEFAULTS.formula));
}

function makeNote() {
    return buildNote(settings.template, rollNow());
}

/** Writes a roll into the mark of chat[idx], on screen and on disk. */
async function writeFate(idx, fate) {
    const c = ctx();
    const mes = c.chat[idx];
    mes.mes = setFate(mes.mes, fate);
    if (mes.extra?.token_count != null) mes.extra.token_count = await c.getTokenCountAsync(mes.mes, 0);
    c.updateMessageBlock(idx, mes);
    await c.saveChat();
}

/** Re-roll mode: a new swipe or a regenerate gets its own roll for the same turn. */
async function rerollTurn() {
    const c = ctx();
    const idx = lastUserIndex(c.chat);
    const old = idx < 0 ? null : findFate(c.chat[idx].mes);
    if (!old) return;
    const fate = rollNow();
    await writeFate(idx, fate);
    console.debug(`${LOG} переброс: ${old.value}/${old.max} → ${fate.value}/${fate.max}`);
}

// ---------- rule injection ----------

function setRule(text) {
    const role = ROLES[settings.role] ?? ROLES.system;
    ctx().setExtensionPrompt(PROMPT_KEY, text, IN_CHAT, 0, false, role);
}

/** Rule on if the player's last turn has a mark, off otherwise. */
function syncRule() {
    const c = ctx();
    const fate = settings.enabled ? findFate(lastUserMessage(c.chat)?.mes) : null;
    setRule(fate ? c.substituteParams(renderRule(settings.rule, fate, settings.formula)) : '');
    return fate;
}

/**
 * Runs for every generation, after any edit the player made to the mark.
 * Impersonation and quiet requests (summaries and the like) are not a reply to the turn.
 */
async function onGeneration(type, _options, dryRun) {
    if (type === 'quiet' || type === 'impersonate') {
        setRule('');
        return;
    }
    if (!dryRun && settings.enabled && settings.reroll && (type === 'swipe' || type === 'regenerate')) await rerollTurn();
    const fate = syncRule();
    if (fate) console.debug(`${LOG} ${type}: правило в промпте, бросок ${fate.value}/${fate.max}`);
}

/**
 * ST saves the message, emits this, and only then renders it and builds the prompt, so an
 * edit here reaches the model and the screen whichever way the message was sent.
 * On a normal send this is also the first moment the new turn exists for syncRule.
 */
async function onMessageSent(id) {
    const c = ctx();
    const mes = c.chat?.[Number(id)];
    // `/send at=` puts a message into the past: leave that one alone and stay armed.
    if (settings.enabled && settings.armed && mes?.is_user && Number(id) === c.chat.length - 1) {
        // A mark already there came from /fate or by hand: it counts as this turn's roll.
        if (!findFate(mes.mes)) {
            mes.mes = appendNote(mes.mes, makeNote(), settings.newline);
            if (mes.extra?.token_count != null) mes.extra.token_count = await c.getTokenCountAsync(mes.mes, 0);
            await c.saveChat();
        }
        if (!settings.sticky) setArmed(false);
    }
    syncRule();
}

/** A finished reply remembers the roll it answered. ST keeps message.extra per swipe. */
function onReceived(id) {
    const c = ctx();
    const n = Number(id);
    const mes = c.chat?.[n];
    if (!mes || mes.is_user || n !== c.chat.length - 1) return;
    const fate = findFate(c.chat[lastUserIndex(c.chat, n)]?.mes);
    mes.extra = mes.extra || {};
    if (fate) mes.extra.fate_roll = fate;
    else delete mes.extra.fate_roll;
}

/** Swiping to an older reply puts its roll back into the player's mark. */
async function onSwiped(id) {
    const c = ctx();
    const n = Number(id);
    const fate = c.chat?.[n]?.extra?.fate_roll;
    if (!settings.enabled || !fate || n !== c.chat.length - 1) return;
    const idx = lastUserIndex(c.chat, n);
    const shown = idx < 0 ? null : findFate(c.chat[idx].mes);
    if (!shown || sameFate(shown, fate)) return;
    await writeFate(idx, fate);
    syncRule();
}

// ---------- button ----------

function setArmed(on) {
    settings.armed = !!on;
    ctx().saveSettingsDebounced();
    drawButton();
}

function drawButton() {
    // Which control shows at which width is up to style.css; these all carry the same state.
    $(`#${WAND_DOT_ID}`).toggleClass('fate-armed', settings.enabled && settings.armed);
    $(`#${MENU_ITEM_ID}`)
        .toggleClass('fate-off', !settings.enabled)
        .toggleClass('fate-armed', settings.armed)
        .find('span').text(settings.armed ? 'Бросок судьбы ●' : 'Бросок судьбы');
    $(`#${BUTTON_ID}`)
        .toggleClass('fate-armed', settings.armed)
        .toggleClass('fate-off', !settings.enabled)
        .attr('aria-pressed', String(settings.armed))
        .attr('title', settings.armed
            ? `Бросок судьбы взведён: ${settings.formula}${settings.sticky ? ', для каждого сообщения' : ', на следующее сообщение'}`
                + (settings.reroll ? ', свайп перебрасывает' : '')
            : 'Бросок судьбы');
}

function addButton() {
    $(`#${BUTTON_ID}`).remove();
    const $b = $(`<div id="${BUTTON_ID}" class="fa-solid fa-dice interactable" tabindex="0" role="button"></div>`);
    $b.on('click', openPanel);
    $b.appendTo('#leftSendForm');

    $(`#${MENU_ITEM_ID}`).remove();
    const $item = $(`<div id="${MENU_ITEM_ID}" class="list-group-item flex-container flexGap5 interactable" tabindex="0">`
        + '<div class="fa-solid fa-dice extensionsMenuExtensionButton"></div><span></span></div>');
    $item.on('click', openPanel);
    $('#extensionsMenu').append($item);

    // A real element: the wand's ::before is its icon, and Story Toolkit's dots use ::after.
    $(`#${WAND_DOT_ID}`).remove();
    $('#extensionsMenuButton').append(`<span id="${WAND_DOT_ID}"></span>`);
    drawButton();
}

/** On the rail beside the chat when there is one; in the input form otherwise. */
function placeButton() {
    $(`#${BUTTON_ID}`).appendTo(document.getElementById(RAIL_ID) || '#leftSendForm');
}

// ---------- panel ----------

function escapeHtml(text) {
    return String(text).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
}

const DICE_NOTES = {
    '3d6': 'колокол: обычный исход почти в половине ходов',
    '2d9': 'треугольник: середина уже, крайности чаще',
    '1d18': 'ровный: каждое число одинаково часто',
};

/** "тяжело 12% · плохо 22% · …" for a dice the panel offers. */
function sharesLine(key) {
    const shares = bandShares(key);
    const names = ['тяжело', 'плохо', 'обычно', 'хорошо', 'удача'];
    return shares ? shares.map((p, i) => `${names[i]} ${p}%`).join(' · ') : '';
}

/** The dice button opens this, like Story Toolkit's Guide: dice and modes, then arm or disarm. */
async function openPanel() {
    if (!settings.enabled) {
        toastr.warning('Fate Dice выключен в настройках.');
        return;
    }
    const c = ctx();
    const choice = (name, value, on, title, note) => `
        <label class="fate-choice">
            <input type="radio" name="${name}" value="${value}" ${on ? 'checked' : ''}>
            <span><b>${title}</b><small>${note}</small></span>
        </label>`;
    const current = diceScale(settings.formula)?.key;
    const diceChoices = Object.keys(DICE).map((key) => choice('fate_dice', key, key === current, key,
        `${DICE_NOTES[key]}<br>${sharesLine(key)}`)).join('');
    const custom = current && !DICE[current]
        ? choice('fate_dice', 'custom', true, `${escapeHtml(current)} — свой`, 'из настроек расширения')
        : '';
    const ownRule = /\{\{fate_scale\}\}/i.test(settings.rule)
        ? ''
        : '<small class="fate-hint">В твоём правиле шкала вписана руками: при смене кубика правь её сам или верни <code>{{fate_scale}}</code>.</small>';
    const html = `
    <div class="fate-panel">
        <h3>🎲 Бросок судьбы</h3>
        <p class="fate-panel-state">${settings.armed ? 'Взведён' : 'Не взведён'}</p>
        <div class="fate-panel-group">
            <div class="fate-panel-title">Кубик</div>
            ${diceChoices}${custom}${ownRule}
        </div>
        <div class="fate-panel-group">
            <div class="fate-panel-title">Когда гаснет</div>
            ${choice('fate_keep', 'once', !settings.sticky, 'После одного хода', 'бросок уходит со следующим сообщением, потом кубик гаснет')}
            ${choice('fate_keep', 'sticky', settings.sticky, 'Пока не сниму', 'бросок к каждому сообщению')}
        </div>
        <div class="fate-panel-group">
            <div class="fate-panel-title">При свайпе ответа</div>
            ${choice('fate_swipe', 'fixed', !settings.reroll, 'Бросок закреплён', 'свайпы и перегенерация идут с тем же числом')}
            ${choice('fate_swipe', 'reroll', settings.reroll, 'Перебрасывать', 'каждый новый свайп — новый бросок; листаешь назад — возвращается число того ответа')}
        </div>
    </div>`;
    const popup = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton: settings.armed ? 'Снять' : 'Взвести',
        cancelButton: 'Закрыть',
    });
    popup.dlg.addEventListener('change', (e) => {
        if (e.target.name === 'fate_keep') settings.sticky = e.target.value === 'sticky';
        else if (e.target.name === 'fate_swipe') settings.reroll = e.target.value === 'reroll';
        else if (e.target.name === 'fate_dice' && DICE[e.target.value]) settings.formula = e.target.value;
        else return;
        settingsChanged();
    });
    if (await popup.show() === c.POPUP_RESULT.AFFIRMATIVE) setArmed(!settings.armed);
}

// ---------- /fate ----------

function onFateCommand() {
    if (!settings.enabled) {
        toastr.warning('Fate Dice выключен в настройках.');
        return '';
    }
    const ta = document.querySelector('#send_textarea');
    if (findFate(ta.value)) return '';
    const note = makeNote();
    ta.value = appendNote(ta.value, note, settings.newline);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return note;
}

function registerCommand() {
    const c = ctx();
    c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
        name: 'fate',
        callback: onFateCommand,
        returns: 'текст добавленной пометки, пусто, если пометка в поле уже есть',
        helpString: 'Бросает кубик Fate Dice и дописывает пометку к тексту в поле ввода.',
    }));
}

// ---------- settings ----------

function loadSettings() {
    const root = ctx().extensionSettings;
    root[MODULE] = Object.assign({}, DEFAULTS, root[MODULE]);
    settings = root[MODULE];
    // An untouched earlier default rule gets the scale macros, so it follows the dice; an
    // untouched 3d6 setup moves to 2d9 as before. Edited rules stay as written.
    const was3d6 = settings.rule === RULE_3D6 && settings.formula.trim() === '3d6';
    if (settings.rule === RULE_3D6 || settings.rule === RULE_2D9) {
        settings.rule = DEFAULTS.rule;
        if (was3d6) settings.formula = DEFAULTS.formula;
        ctx().saveSettingsDebounced();
        console.log(`${LOG} правило по умолчанию переведено на макросы {{fate_dice}} и {{fate_scale}}.`);
    }
}

function drawHints() {
    const formulaOk = !!parseFormula(settings.formula);
    $('#fate_formula_hint').toggle(!formulaOk);
    // A template the regex cannot read would roll, but the rule would never turn on.
    const templateOk = !!findFate(buildNote(settings.template, SAMPLE));
    $('#fate_template_hint').toggle(!templateOk);
}

/** After any change, from the Extensions panel or the dice window. */
function settingsChanged() {
    ctx().saveSettingsDebounced();
    $('#fate_sticky').prop('checked', settings.sticky);
    $('#fate_reroll').prop('checked', settings.reroll);
    if (document.activeElement?.id !== 'fate_formula') $('#fate_formula').val(settings.formula);
    drawButton();
    drawHints();
    syncRule();
}

function addSettingsPanel() {
    const html = `
    <div class="fate-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>🎲 Fate Dice</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label"><input type="checkbox" id="fate_enabled"> Включено</label>
                <label class="checkbox_label"><input type="checkbox" id="fate_sticky"> Не гаснет после отправки: бросок к каждому сообщению</label>
                <label class="checkbox_label"><input type="checkbox" id="fate_reroll"> Перебрасывать при свайпе и перегенерации</label>
                <small>То же выбирается в окошке, которое открывает кнопка с кубиком.</small>
                <label for="fate_formula">Кубик (NdM): 3d6, 2d9 и 1d18 есть в окошке кнопки, здесь можно вписать любой</label>
                <input type="text" id="fate_formula" class="text_pole" spellcheck="false">
                <small id="fate_formula_hint" class="fate-hint">Нужен вид NdM, например 3d6. Пока формула неверна, бросается ${DEFAULTS.formula}.</small>
                <label for="fate_template">Шаблон пометки: <code>{{fate}}</code> — число, <code>{{fate_max}}</code> — максимум</label>
                <input type="text" id="fate_template" class="text_pole" spellcheck="false">
                <small id="fate_template_hint" class="fate-hint">Правило узнаёт только пометку вида <code>[🎲 … {{fate}}/{{fate_max}}]</code>. С таким шаблоном оно не включится.</small>
                <label class="checkbox_label"><input type="checkbox" id="fate_newline"> Пометка с новой строки</label>
                <label for="fate_rule">Правило для модели: те же <code>{{fate}}</code> и <code>{{fate_max}}</code>, а также <code>{{user}}</code></label>
                <textarea id="fate_rule" class="text_pole" rows="10"></textarea>
                <small><code>{{fate_dice}}</code> — кубик и диапазон, <code>{{fate_scale}}</code> — шкала под выбранный кубик (у своего кубика — пять равных полос).</small>
                <label for="fate_role">Роль правила</label>
                <select id="fate_role" class="text_pole">
                    <option value="system">system</option>
                    <option value="user">user</option>
                </select>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);

    const bindCheck = (id, key) => $(id).prop('checked', settings[key]).on('input', function () {
        settings[key] = this.checked;
        settingsChanged();
    });
    const bindText = (id, key) => $(id).val(settings[key]).on('input', function () {
        settings[key] = String($(this).val());
        settingsChanged();
    });
    bindCheck('#fate_enabled', 'enabled');
    bindCheck('#fate_sticky', 'sticky');
    bindCheck('#fate_reroll', 'reroll');
    bindCheck('#fate_newline', 'newline');
    bindText('#fate_formula', 'formula');
    bindText('#fate_template', 'template');
    bindText('#fate_rule', 'rule');
    bindText('#fate_role', 'role');
    drawHints();
}

// ---------- start ----------

jQuery(() => {
    loadSettings();
    addSettingsPanel();
    addButton();
    registerCommand();

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.GENERATION_AFTER_COMMANDS, onGeneration);
    eventSource.on(eventTypes.MESSAGE_SENT, onMessageSent);
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onReceived);
    eventSource.on(eventTypes.MESSAGE_SWIPED, onSwiped);
    eventSource.on(eventTypes.CHAT_CHANGED, syncRule);
    // Late listeners still get APP_READY; by then Story Toolkit has built its rail.
    eventSource.on(eventTypes.APP_READY, placeButton);
    console.log(`${LOG} загружен.`);
});
