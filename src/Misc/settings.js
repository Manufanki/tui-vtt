import { moduleName } from "../../tui-vtt.js";
import { qualityReport, DEFAULT_QUALITY, makeTemplate, templateFromSides } from "../Pattern/geometry.js";
import { generatePatterns, patternsToSvg, DEFAULT_GENERATOR } from "../Pattern/generator.js";
import { PatternRecorder } from "../Pattern/tracker.js";
import { getTemplates, getPxPerMm, refreshTrackerConfig, recording, overlay, DEFAULT_PX_PER_MM, tracker } from "../analyzeTouch.js";
import { RecordingOverlay } from "./overlay.js";
import { PatternFlags } from "./PatternFlags.js";
import { mergeObj } from "./compat.js";

const refresh = () => { try { refreshTrackerConfig(); } catch (e) { /* not ready yet */ } };

export const registerSettings = function () {
    const world = (key, type, def, extra = {}) => game.settings.register(moduleName, key, { scope: "world", config: false, type, default: def, ...extra });
    const client = (key, type, def, extra = {}) => game.settings.register(moduleName, key, { scope: "client", config: false, type, default: def, ...extra });

    world("touchTimeout", Number, 1000);
    world("tapTimeout", Number, 10);          // minimum duration of a tap (ms), filters blips/ghost touches
    world("touchScaleX", Number, 1);          // fine calibration around the screen centre
    world("touchScaleY", Number, 1);
    world("zoomFactor", Number, 0.35);
    world("rotationThreshold", Number, 20);
    world("deselect", Boolean, true);
    world("movementMarker", Boolean, true);
    world("touchNavigation", Boolean, true);
    world("EnNonOwned", Boolean, true);
    world("collisionPrevention", Boolean, false);
    world("HideElements", Boolean, false);
    world("TargetName", String, "Observer");
    world("patternSetup", Array, [], { onChange: refresh });
    // new in 1.1
    world("fingerDrag", Boolean, true);
    world("patternRotation", Boolean, true);
    world("confirmMs", Number, 80, { onChange: refresh });
    world("graceMs", Number, 400, { onChange: refresh });
    world("smoothing", Boolean, true, { onChange: refresh });
    world("qualitySettings", Object, { ...DEFAULT_QUALITY });
    world("generatorSettings", Object, { ...DEFAULT_GENERATOR });

    client("menuOpen", Boolean, false);
    client("pxPerMm", Number, 0, { onChange: refresh }); // 0 = assume 96 dpi
    client("debugOverlay", Boolean, false, { onChange: refresh });

    game.settings.register(moduleName, "PatternId", { scope: "world", config: false, type: Number, default: -1 });

    game.settings.registerMenu(moduleName, "config", {
        name: "TUI-VTT.Config.Title",
        label: "TUI-VTT.Config.Open",
        hint: "TUI-VTT.Config.OpenHint",
        icon: "fas fa-fingerprint",
        type: tuiConfig,
        restricted: false
    });
};

const NUMBER_SETTINGS = new Set(["touchTimeout", "tapTimeout", "touchScaleX", "touchScaleY", "zoomFactor", "rotationThreshold", "confirmMs", "graceMs", "pxPerMm"]);

function previewSvg(t, size = 56) {
    if (!t.sides || t.sides.some(s => !(s > 0))) return `<svg width="${size}" height="${size}"><text x="50%" y="55%" text-anchor="middle" font-size="22" fill="currentColor" opacity="0.4">?</text></svg>`;
    const r = Math.max(...t.vertices.map(v => Math.hypot(v.x, v.y)));
    const s = (size / 2 - 7) / r;
    const pts = t.vertices.map(v => `${(size / 2 + v.x * s).toFixed(1)},${(size / 2 + v.y * s).toFixed(1)}`);
    const dots = t.vertices.map((v, i) => `<circle cx="${(size / 2 + v.x * s).toFixed(1)}" cy="${(size / 2 + v.y * s).toFixed(1)}" r="4" fill="${i === 0 ? "#d55" : "currentColor"}"/>`).join("");
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><polygon points="${pts.join(" ")}" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.5"/>${dots}</svg>`;
}

// Config Form for TUI-VTT
export class tuiConfig extends FormApplication {
    constructor(data, options) {
        super(data, options);
        this.restart = false;
        this.generated = [];
    }

    static get defaultOptions() {
        return mergeObj(super.defaultOptions, {
            id: "tui-vtt_Config",
            title: game.i18n.localize("TUI-VTT.Config.Title"),
            template: "./modules/tui-vtt/templates/config.html",
            classes: ["tui-vtt-config"],
            width: 760,
            height: "auto",
            resizable: true,
            closeOnSubmit: false,
            submitOnChange: false,
            scrollY: [".tab"],
            tabs: [{ navSelector: ".tabs", contentSelector: ".tui-content", initial: "patterns" }]
        });
    }

    get patterns() {
        return getTemplates();
    }

    getData() {
        const get = key => game.settings.get(moduleName, key);
        const quality = { ...DEFAULT_QUALITY, ...get("qualitySettings") };
        const patterns = this.patterns;
        const tokens = canvas?.tokens?.placeables ?? [];
        const pxPerMm = getPxPerMm();
        const screenW = window.screen.width, screenH = window.screen.height;
        const diag = Math.hypot(screenW, screenH) / pxPerMm / 25.4;
        const maxTouch = navigator.maxTouchPoints || 0;

        const rows = patterns.map((t, i) => {
            const issues = qualityReport(t, patterns, quality);
            const linked = tokens.filter(tk => PatternFlags.PatternId(tk.document) === Number(t.id)).map(tk => tk.name);
            const level = issues.some(x => x.level === "error") ? "error" : issues.some(x => x.level === "warn") ? "warn" : "ok";
            return {
                index: i,
                id: t.id,
                name: t.name ?? "",
                tolerance: Number(t.tolerance ?? 3).toFixed(1),
                rotationOffset: Number(t.rotationOffset ?? 0),
                sides: t.sides.every(s => s > 0) ? t.sides.map(s => s.toFixed(1)).join(" · ") : "-",
                jitter: t.jitter ? t.jitter.toFixed(2) : null,
                source: t.source ?? "recorded",
                preview: previewSvg(t),
                issues,
                level,
                linked: linked.join(", "),
                linkedCount: linked.length
            };
        });
        const generator = { ...DEFAULT_GENERATOR, ...get("generatorSettings") };

        return {
            users: game.users.map(u => ({ name: u.name, selected: u.name === get("TargetName") })),
            targetName: get("TargetName"),
            deselect: get("deselect"),
            movementMarker: get("movementMarker"),
            touchNavigation: get("touchNavigation"),
            nonOwnedMovement: get("EnNonOwned"),
            collision: get("collisionPrevention"),
            hideElements: get("HideElements"),
            fingerDrag: get("fingerDrag"),
            patternRotation: get("patternRotation"),
            touchTimeout: get("touchTimeout"),
            tapTimeout: get("tapTimeout"),
            touchScaleX: get("touchScaleX"),
            touchScaleY: get("touchScaleY"),
            zoomFactor: get("zoomFactor"),
            rotationThreshold: get("rotationThreshold"),
            confirmMs: get("confirmMs"),
            graceMs: get("graceMs"),
            smoothing: get("smoothing"),
            debugOverlay: get("debugOverlay"),
            pxPerMm: pxPerMm.toFixed(3),
            pxPerMmCalibrated: Number(get("pxPerMm")) > 0,
            rulerPx: Math.round(100 * pxPerMm),
            screen: {
                maxTouch: maxTouch || "?",
                maxMinis: maxTouch ? Math.floor(maxTouch / 3) : "?",
                css: `${screenW} × ${screenH}`,
                dpr: window.devicePixelRatio,
                size: `${Math.round(screenW / pxPerMm)} × ${Math.round(screenH / pxPerMm)} mm (${diag.toFixed(0)}″)`,
                lowTouch: maxTouch > 0 && maxTouch < 10
            },
            quality,
            generator,
            generated: this.generated.map(t => ({ id: t.id, sides: t.sides.map(s => s.toFixed(1)).join(" · "), preview: previewSvg(t, 44) })),
            generatedCount: this.generated.length,
            patterns: rows,
            patternCount: rows.length,
            problemCount: rows.filter(r => r.level !== "ok").length,
            isGM: game.user.isGM
        };
    }

    async _updateObject() { /* settings are saved on change */ }

    activateListeners(html) {
        super.activateListeners(html);

        // Generic settings: <input data-setting="key">
        html.find("[data-setting]").on("change", async ev => {
            const el = ev.currentTarget;
            const key = el.dataset.setting;
            let value = el.type === "checkbox" ? el.checked : el.value;
            if (NUMBER_SETTINGS.has(key)) value = Number(value);
            html.find(`[data-setting="${key}"]`).not(el).val(value);
            if (key === "TargetName" || key === "HideElements") this.restart = true;
            await this.setSettings(key, value);
        });

        // Object settings (quality / generator): <input data-object="qualitySettings" data-key="pitch">
        html.find("[data-object]").on("change", async ev => {
            const el = ev.currentTarget;
            const obj = { ...game.settings.get(moduleName, el.dataset.object) };
            obj[el.dataset.key] = el.type === "checkbox" ? el.checked : Number(el.value);
            await this.setSettings(el.dataset.object, obj);
            if (el.dataset.object === "qualitySettings") this.render(false);
        });

        // Calibration ruler: live preview while dragging
        html.find("input[name=pxPerMmRange]").on("input", ev => {
            const v = Number(ev.currentTarget.value);
            html.find(".tui-ruler-bar").css("width", `${Math.round(100 * v)}px`);
            html.find("input[name=pxPerMmNumber]").val(v.toFixed(3));
        });
        html.find("input[name=pxPerMmRange], input[name=pxPerMmNumber]").on("change", async ev => {
            await this.setSettings("pxPerMm", Number(ev.currentTarget.value));
            this.render(false);
        });
        html.find("[data-action=resetCalibration]").on("click", async () => { await this.setSettings("pxPerMm", 0); this.render(false); });
        html.find("[data-action=touchTest]").on("click", () => overlay.openTest());

        // Pattern table
        html.find("[data-pattern-field]").on("change", async ev => {
            const el = ev.currentTarget;
            const index = Number(el.closest("[data-index]").dataset.index);
            const field = el.dataset.patternField;
            const list = this.patterns;
            list[index][field] = field === "name" ? el.value : Number(el.value);
            await this.savePatterns(list);
        });
        html.find("[data-action=addPattern]").on("click", async () => {
            const list = this.patterns;
            const nextId = list.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
            list.push({ ...makeTemplate([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }], { id: nextId }), sides: [0, 0, 0] });
            await this.savePatterns(list);
        });
        html.find("[data-action=deletePattern]").on("click", async ev => {
            const index = Number(ev.currentTarget.closest("[data-index]").dataset.index);
            const list = this.patterns;
            const p = list[index];
            const ok = await Dialog.confirm({
                title: game.i18n.localize("TUI-VTT.Config.Delete"),
                content: `<p>${game.i18n.format("TUI-VTT.Config.DeleteConfirm", { id: p.id })}</p>`
            });
            if (!ok) return;
            list.splice(index, 1);
            await this.savePatterns(list);
        });
        html.find("[data-action=recordPattern]").on("click", ev => {
            const index = Number(ev.currentTarget.closest("[data-index]").dataset.index);
            this.recordPattern(index);
        });

        // Import / export (e.g. from the Blender token generator)
        html.find("[data-action=exportPatterns]").on("click", () => {
            const save = foundry.utils?.saveDataToFile ?? globalThis.saveDataToFile;
            save(JSON.stringify({ module: moduleName, version: 1, patterns: this.patterns }, null, 2), "application/json", "tui-vtt-patterns.json");
        });
        html.find("[data-action=importPatterns]").on("click", () => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".json,application/json";
            input.addEventListener("change", async () => {
                const file = input.files?.[0];
                if (!file) return;
                try {
                    const n = await this.importPatterns(JSON.parse(await file.text()));
                    ui.notifications.info(game.i18n.format("TUI-VTT.Config.Imported", { n }));
                } catch (err) {
                    console.error("TUI-VTT |", err);
                    ui.notifications.error(game.i18n.localize("TUI-VTT.Config.ImportFailed"));
                }
            });
            input.click();
        });

        // Generator
        html.find("[data-action=generate]").on("click", () => {
            const o = { ...DEFAULT_GENERATOR, ...game.settings.get(moduleName, "generatorSettings"), seed: Math.floor(Math.random() * 1e9) };
            this.generated = generatePatterns(o);
            if (!this.generated.length) ui.notifications.warn(game.i18n.localize("TUI-VTT.Generator.None"));
            this.render(false);
        });
        html.find("[data-action=addGenerated]").on("click", async () => {
            const list = this.patterns;
            let nextId = list.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
            for (const t of this.generated) list.push({ ...t, id: nextId++ });
            await this.savePatterns(list);
            ui.notifications.info(game.i18n.format("TUI-VTT.Generator.Added", { n: this.generated.length }));
        });
        html.find("[data-action=downloadSvg]").on("click", () => {
            const g = { ...DEFAULT_GENERATOR, ...game.settings.get(moduleName, "generatorSettings") };
            const source = this.generated.length ? this.generated : this.patterns.filter(p => p.sides.every(s => s > 0));
            const svg = patternsToSvg(source, { markerDiameter: g.markerDiameter, baseDiameter: Math.ceil(g.maxSide * 1.25) });
            const save = foundry.utils?.saveDataToFile ?? globalThis.saveDataToFile;
            save(svg, "image/svg+xml", "tui-vtt-patterns.svg");
        });
    }

    /**
     * Import patterns from JSON: an array or {patterns: [...]}. Entries need an id and either
     * vertices (mm, screen frame) or three side lengths. Patterns with the same id are replaced.
     */
    async importPatterns(data) {
        const entries = Array.isArray(data) ? data : data?.patterns;
        if (!Array.isArray(entries)) throw new Error("No patterns array");
        const list = this.patterns;
        let n = 0;
        for (const e of entries) {
            const id = Number(e?.id);
            if (!Number.isFinite(id) || id < 0) continue;
            const extra = { id, name: String(e.name ?? ""), tolerance: Number(e.tolerance) > 0 ? Number(e.tolerance) : 3, rotationOffset: Number(e.rotationOffset) || 0, source: e.source ?? "imported" };
            let t = null;
            const v = e.vertices;
            if (Array.isArray(v) && v.length === 3 && v.every(p => Number.isFinite(Number(p?.x)) && Number.isFinite(Number(p?.y)))) {
                t = makeTemplate(v.map(p => ({ x: Number(p.x), y: Number(p.y) })), extra);
            } else if (Array.isArray(e.sides) && e.sides.length === 3 && e.sides.every(x => Number(x) > 0)) {
                t = templateFromSides(e.sides.map(Number), extra);
            }
            if (!t || t.sides.some(x => !(x > 0))) continue;
            const i = list.findIndex(p => Number(p.id) === id);
            if (i >= 0) list[i] = t; else list.push(t);
            n++;
        }
        await this.savePatterns(list);
        return n;
    }

    async savePatterns(list) {
        await this.setSettings("patternSetup", list.map(p => ({ ...p })));
        this.render(false);
    }

    /**
     * Record a pattern: the mini stands still on the screen while 60 samples are averaged.
     * Recognition is suspended meanwhile so the mini is never claimed by an existing pattern.
     */
    recordPattern(index) {
        const list = this.patterns;
        const target = list[index];
        const recorder = new PatternRecorder({ samples: 60 });
        const finish = async (result) => {
            recording.active = false;
            recording.onFrame = null;
            clearInterval(timer);
            ov.close();
            tracker.clear();
            if (!result) return;
            const fresh = this.patterns;
            const i = fresh.findIndex(p => Number(p.id) === Number(target.id));
            const merged = { ...result, id: target.id, name: target.name ?? "", rotationOffset: target.rotationOffset ?? 0, source: "recorded" };
            if (i >= 0) fresh[i] = merged; else fresh.push(merged);
            await this.savePatterns(fresh);
            ui.notifications.info(game.i18n.format("TUI-VTT.Record.Done", { id: target.id, sides: merged.sides.map(s => s.toFixed(1)).join(" / "), tol: merged.tolerance }));
        };
        const ov = new RecordingOverlay({ title: game.i18n.format("TUI-VTT.Record.Title", { id: target.id }), onCancel: () => finish(null) });
        let points = [];
        let stableSince = null;
        recording.active = true;
        recording.onFrame = pts => { points = pts; };
        const timer = setInterval(() => {
            const k = getPxPerMm();
            if (points.length !== 3) {
                stableSince = null;
                ov.update({ points, pxPerMm: k, progress: recorder.progress, message: game.i18n.format("TUI-VTT.Record.Place", { n: points.length }) });
                return;
            }
            stableSince ??= performance.now();
            if (performance.now() - stableSince < 300) {
                ov.update({ points, pxPerMm: k, progress: recorder.progress, message: game.i18n.localize("TUI-VTT.Record.Hold") });
                return;
            }
            recorder.add(points);
            const r = recorder.result();
            ov.update({
                points, pxPerMm: k, progress: recorder.progress,
                message: game.i18n.localize("TUI-VTT.Record.Hold"),
                stats: `${r.sides.map(s => s.toFixed(1)).join(" / ")} mm · ±${recorder.jitter().toFixed(2)} mm`
            });
            if (recorder.done) finish(recorder.result());
        }, 33);
    }

    async setSettings(settingId, val) {
        const sett = game.settings.settings.get(`${moduleName}.${settingId}`);
        if (sett.scope == "client" || game.user.isGM) return await game.settings.set(moduleName, settingId, val);
        game.socket.emit(`module.${moduleName}`, { msgType: "setSettings", settingId, value: val });
    }

    async close(options) {
        if (this.restart) {
            game.socket.emit(`module.${moduleName}`, { msgType: "refresh" });
            window.location.reload();
        }
        return super.close(options);
    }
}

export { DEFAULT_PX_PER_MM };
