import { moduleName } from "../../tui-vtt.js";
import { PatternFlags, cPatternIdF } from "../Misc/PatternFlags.js";
import { toElement } from "./compat.js";

const cPatternIcon = "fas fa-fingerprint";
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/**
 * Adds a "Pattern" selector to the token configuration.
 * v10-v12 (AppV1, jQuery): own tab. v13 (AppV2, HTMLElement): a fieldset in the Identity tab.
 */
export class PatternSheetSettings {
    static SheetSetting(app, html) {
        const root = toElement(html);
        if (!root || root.querySelector(`[name="flags.${moduleName}.${cPatternIdF}"]`)) return;
        const doc = app.document ?? app.object;
        const current = PatternFlags.PatternId(doc);
        const patterns = (game.settings.get(moduleName, "patternSetup") ?? []).filter(p => Number(p?.id) >= 0);

        const options = [`<option value="-1" ${!Number.isFinite(current) || current < 0 ? "selected" : ""}>${game.i18n.localize("TUI-VTT.Token.NoPattern")}</option>`]
            .concat(patterns.map(p => {
                const id = Number(p.id);
                const label = `#${id}${p.name ? " " + esc(p.name) : ""}`;
                return `<option value="${id}" ${id === current ? "selected" : ""}>${label}</option>`;
            }));
        if (Number.isFinite(current) && current >= 0 && !patterns.some(p => Number(p.id) === current)) {
            options.push(`<option value="${current}" selected>#${current} (${game.i18n.localize("TUI-VTT.Token.UnknownPattern")})</option>`);
        }

        const field = `
            <div class="form-group">
                <label><i class="${cPatternIcon}"></i> ${game.i18n.localize("TUI-VTT.Token.PatternId")}</label>
                <div class="form-fields">
                    <select name="flags.${moduleName}.${cPatternIdF}" data-dtype="Number">${options.join("")}</select>
                </div>
                <p class="hint">${game.i18n.localize("TUI-VTT.Token.PatternHint")}</p>
            </div>`;

        // AppV1 token config (v10-v12): add a tab
        const tabs = root.querySelector('nav.sheet-tabs[data-group="main"]');
        const resources = root.querySelector('div.tab[data-tab="resources"]');
        if (tabs && resources) {
            tabs.insertAdjacentHTML("beforeend", `<a class="item" data-tab="${moduleName}"><i class="${cPatternIcon}"></i> ${game.i18n.localize("TUI-VTT.Token.PatternTitle")}</a>`);
            resources.insertAdjacentHTML("afterend", `<div class="tab" data-group="main" data-tab="${moduleName}">${field}</div>`);
            app.setPosition?.({ height: "auto" });
            return;
        }
        // AppV2 token config (v13): append to the identity tab (or the first tab)
        const target = root.querySelector('.tab[data-tab="identity"]') ?? root.querySelector(".tab") ?? root.querySelector("form") ?? root;
        target.insertAdjacentHTML("beforeend", `<fieldset class="tui-vtt-pattern"><legend>${game.i18n.localize("TUI-VTT.Token.PatternTitle")}</legend>${field}</fieldset>`);
    }
}
