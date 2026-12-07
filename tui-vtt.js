import { tuiConfig, registerSettings } from "./src/Misc/settings.js";
import { analyzeTouch, startTracking } from "./src/analyzeTouch.js";
import { PatternSheetSettings } from "./src/Misc/PatternSheetSettings.js";
import { toElement } from "./src/Misc/compat.js";

//Global variables
export const moduleName = "tui-vtt";
export let configDialog;

let hideElements = false;
let enableModule = false;

Handlebars.registerHelper('ifCond', function (v1, v2, options) {
    if (v1 === v2) return options.fn(this);
    return options.inverse(this);
});

Handlebars.registerHelper('ifNCond', function (v1, v2, options) {
    if (v1 === v2) return options.inverse(this);
    return options.fn(this);
});

Hooks.on('ready', () => {
    enableModule = game.user.name == game.settings.get(moduleName, 'TargetName');
    hideElements = game.settings.get(moduleName, 'HideElements') && game.user.isGM == false;
    if (enableModule || game.user.isGM) {
        const opts = { passive: false };
        document.addEventListener('touchstart', e => analyzeTouch('start', e), opts);
        document.addEventListener('touchmove', e => analyzeTouch('move', e), opts);
        document.addEventListener('touchend', e => analyzeTouch('end', e), opts);
        document.addEventListener('touchcancel', e => analyzeTouch('end', e), opts);
        startTracking();
        if (enableModule) document.body.classList.add('tui-table');
        if (hideElements) document.body.classList.add('tui-hide-ui');
    }

    if (!enableModule && !game.user.isGM) return;

    game.socket.on(`module.${moduleName}`, (payload) => {
        if (game.user.id == payload.receiverId) {
            if (payload.msgType == "moveToken") {
                let token = canvas.tokens.get(payload.tokenId);
                if (token != undefined) token.document.update({ x: payload.newCoords.x, y: payload.newCoords.y, rotation: payload.rotation });
            }
            if (payload.msgType == "updateTokenPosition") {
                let token = canvas.tokens.get(payload.tokenId);
                if (token != undefined) {
                    token.document.x = payload.newCoords.x;
                    token.document.y = payload.newCoords.y;
                    token.document.rotation = payload.rotation;
                    token.refresh();
                }
            }
        }
        else if (payload.msgType == 'refresh') {
            window.location.reload();
        }
        if (game.user.isGM && payload.msgType == 'setSettings') {
            game.settings.set(moduleName, payload.settingId, payload.value);
        }
    });

    if (game.user.isGM) game.settings.set(moduleName, 'menuOpen', false);
});

/** Shortcut button in the Game Settings sidebar (v10-v12 jQuery, v13 HTMLElement) */
function addSidebarButton(html) {
    const root = toElement(html);
    if (!root || root.querySelector('#TUI-VTT_ConfigBtn')) return;
    const section = document.createElement('section');
    section.id = 'tui-section';
    section.className = 'tui-sidebar flexcol';
    section.innerHTML = `<h4 class="divider">TUI VTT</h4>
        <button type="button" id="TUI-VTT_ConfigBtn"><i class="fas fa-fingerprint"></i> ${game.i18n.localize("TUI-VTT.Config.Title")}</button>`;
    const anchor = root.querySelector("#settings-game") ?? root.querySelector("section.settings") ?? root.querySelector("section");
    if (anchor) anchor.after(section); else root.prepend(section);
    section.querySelector('button').addEventListener('click', () => configDialog.render(true));
}

Hooks.on('renderSidebarTab', (app, html) => {
    if (app.options?.id == 'settings' || app.id == 'settings') addSidebarButton(html);
});
Hooks.on('renderSettings', (app, html) => addSidebarButton(html));

Hooks.once('init', function () {
    registerSettings();
    configDialog = new tuiConfig();
});

Hooks.on("renderTokenConfig", (app, html, data) => PatternSheetSettings.SheetSetting(app, html, data));
