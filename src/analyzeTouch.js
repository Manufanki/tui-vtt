import { moduleName } from "../tui-vtt.js";
import { TouchToken } from "./Tokens/TouchToken.js";
import { PatternToken } from "./Tokens/PatternToken.js";
import { debug, findTokenById, findToken } from "./Misc/misc.js";
import { Touch, TouchType } from "./Misc/Touch.js";
import { PatternTracker } from "./Pattern/tracker.js";
import { migrateLegacyTemplate } from "./Pattern/geometry.js";
import { clientToCanvas } from "./Misc/compat.js";
import { TouchOverlay } from "./Misc/overlay.js";

/** Active touches by identifier */
const Touches = new Map();
/** Single-finger token drags by touch id */
const TouchTokens = new Map();
/** Pattern tokens by pattern id */
const PatternTokens = new Map();
/** Pattern ids for which "no token" was already reported */
const missingReported = new Set();

let pauseTimeoutCheck = false;
let lastMiddlePoint = -1;
let zoomHistory = [];
let startZoom = -1;
let tickHandle = null;
let eventQueue = Promise.resolve();

export const tracker = new PatternTracker();
export const overlay = new TouchOverlay();
/** While a pattern is being recorded, recognition is suspended and the recorder gets the raw touches */
export const recording = { active: false, onFrame: null };

// ---------------------------------------------------------------------------
// Units and settings
// ---------------------------------------------------------------------------

export const DEFAULT_PX_PER_MM = 96 / 25.4;

/** CSS pixels per millimetre on this display (client setting, calibrated in the config) */
export function getPxPerMm() {
    const v = Number(game.settings.get(moduleName, "pxPerMm"));
    return v > 0 ? v : DEFAULT_PX_PER_MM;
}

export function clientToMm(p) {
    const k = getPxPerMm();
    return { x: p.x / k, y: p.y / k };
}

export function mmToClient(p) {
    const k = getPxPerMm();
    return { x: p.x * k, y: p.y * k };
}

/** Pattern templates in the current (mm) format; legacy pixel templates are converted on the fly */
export function getTemplates() {
    const raw = game.settings.get(moduleName, "patternSetup") ?? [];
    return raw.map(t => migrateLegacyTemplate(t, getPxPerMm())).filter(Boolean);
}

export function refreshTrackerConfig() {
    tracker.setOptions({
        confirmMs: Number(game.settings.get(moduleName, "confirmMs")),
        graceMs: Number(game.settings.get(moduleName, "graceMs")),
        smoothing: game.settings.get(moduleName, "smoothing")
    });
    tracker.setTemplates(getTemplates());
    overlay.setMode(game.settings.get(moduleName, "debugOverlay") ? "debug" : overlay.mode === "test" ? "test" : "off");
}

/** Start the periodic update. Stationary minis produce no touch events, so confirmation/grace need a clock. */
export function startTracking() {
    refreshTrackerConfig();
    if (tickHandle) clearInterval(tickHandle);
    tickHandle = setInterval(() => runTracker(performance.now()), 33);
}

// ---------------------------------------------------------------------------
// Touch input
// ---------------------------------------------------------------------------

/** Fine calibration from the old X/Y scale settings, applied around the screen centre */
function clientCoords(touch) {
    const sx = Number(game.settings.get(moduleName, "touchScaleX")) || 1;
    const sy = Number(game.settings.get(moduleName, "touchScaleY")) || 1;
    const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
    return { x: cx + (touch.clientX - cx) * sx, y: cy + (touch.clientY - cy) * sy };
}

export async function analyzeTouch(type, data) {
    const now = performance.now();

    // 1. Bookkeeping ALWAYS runs (also while paused) so no touch can get stuck.
    for (const touch of data.changedTouches) {
        const id = touch.identifier;
        const client = clientCoords(touch);
        if (type === "start") {
            Touches.set(id, new Touch(id, touch, TouchType.Generic, client));
            tracker.touchDown(id, clientToMm(client), now);
        } else if (type === "move") {
            const t = Touches.get(id);
            if (t) t.setTouch(touch, client);
            tracker.touchMove(id, clientToMm(client), now);
        }
    }
    // The browser's list of active touches is authoritative: drop anything it no longer reports
    const active = [...data.touches].map(t => t.identifier);
    tracker.sync(active, now);
    for (const id of [...Touches.keys()]) {
        if (!active.includes(id) && !(type === "end" && [...data.changedTouches].some(t => t.identifier === id))) await endTouch(id, false);
    }

    if (recording.active) {
        if (type === "end") for (const t of data.changedTouches) { tracker.touchUp(t.identifier, now); Touches.delete(t.identifier); }
        recording.onFrame?.([...Touches.values()].map(t => clientToMm(t.getCoordinates())));
        return;
    }

    if (game.paused) {
        if (type === "end") for (const t of data.changedTouches) await endTouch(t.identifier, false);
        if (type === "start" && !pauseTimeoutCheck) {
            ui.notifications.warn("TUI-VTT: " + game.i18n.localize("GAME.PausedWarning"));
            pauseTimeoutCheck = true;
            setTimeout(() => { pauseTimeoutCheck = false; }, 1000);
        }
        return;
    }

    for (const touch of data.changedTouches) {
        const id = touch.identifier;
        const t = Touches.get(id);
        if (!t) continue;
        const coordinates = t.getCoordinates();
        const scaledCoordinates = clientToCanvas(coordinates);

        if (type === "start") {
            await runTracker(now);
            if (classifyByTracker(t)) continue;
            if (game.settings.get(moduleName, "fingerDrag") && await findTouchToken(id, coordinates, scaledCoordinates, data)) {
                t.touchType = TouchType.Token;
                continue;
            }
            // Two free generic touches -> pan/zoom
            const generic = [...Touches.values()].filter(x => x.touchType === TouchType.Generic);
            if (game.settings.get(moduleName, "touchNavigation") && generic.length === 2 && Touches.size === 2) {
                startZoom = canvas.stage.scale.y;
                generic.forEach(n => { n.touchType = TouchType.Navigation; });
            } else {
                resetNavigation();
                [...Touches.values()].filter(x => x.touchType === TouchType.Navigation).forEach(n => { n.touchType = TouchType.Generic; });
            }
        } else if (type === "move") {
            if (t.touchType === TouchType.Token) {
                await TouchTokens.get(id)?.update(coordinates, scaledCoordinates, false, data);
            } else if (t.touchType === TouchType.Navigation) {
                const nav = [...Touches.values()].filter(x => x.touchType === TouchType.Navigation);
                if (nav.length === 2) navigation(nav[0], nav[1]);
            }
        } else if (type === "end") {
            await endTouch(id, true);
        }
    }
    if (type !== "start") await runTracker(now);
}

/** If the tracker claimed a touch for a pattern (or flagged it as a ghost), switch its type */
function classifyByTracker(t) {
    const owner = tracker.ownerOf(t.id);
    if (owner === "ghost") { t.touchType = TouchType.Ghost; return true; }
    if (typeof owner === "number") { t.touchType = TouchType.Pattern; return true; }
    return false;
}

async function endTouch(id, interactive) {
    const t = Touches.get(id);
    tracker.touchUp(id, performance.now());
    if (!t) return;
    Touches.delete(id);
    if (t.touchType === TouchType.Generic && interactive) {
        if (performance.now() - t.startTime >= Number(game.settings.get(moduleName, "tapTimeout"))) {
            genericTouch("end", t.getCoordinates(), clientToCanvas(t.getCoordinates()));
        }
    } else if (t.touchType === TouchType.Token) {
        const tToken = TouchTokens.get(id);
        TouchTokens.delete(id);
        if (tToken) await tToken.dropToken();
    } else if (t.touchType === TouchType.Navigation) {
        resetNavigation();
    }
}

// ---------------------------------------------------------------------------
// Pattern tracking -> Foundry tokens
// ---------------------------------------------------------------------------

export function runTracker(now) {
    if (recording.active) { overlay.draw(tracker.snapshot(), getPxPerMm()); return eventQueue; }
    const events = tracker.update(now);
    // touches that were claimed by a pattern stop acting as fingers
    for (const t of Touches.values()) {
        const owner = tracker.ownerOf(t.id);
        if (typeof owner === "number" && t.touchType !== TouchType.Pattern) {
            if (t.touchType === TouchType.Token) {
                const tToken = TouchTokens.get(t.id);
                TouchTokens.delete(t.id);
                tToken?.cancel();
            }
            if (t.touchType === TouchType.Navigation) resetNavigation();
            t.touchType = TouchType.Pattern;
        } else if (owner === "ghost" && t.touchType !== TouchType.Ghost && t.touchType !== TouchType.Token) {
            t.touchType = TouchType.Ghost;
        } else if (owner === null && t.touchType === TouchType.Pattern) {
            t.touchType = TouchType.Ghost; // detached leg: never let it become a tap
        }
    }
    overlay.draw(tracker.snapshot(), getPxPerMm());
    if (events.length) eventQueue = eventQueue.then(() => handlePatternEvents(events)).catch(err => console.error("TUI-VTT |", err));
    return eventQueue;
}

async function handlePatternEvents(events) {
    for (const ev of events) {
        const client = ev.center ? mmToClient(ev.center) : null;
        const rotation = (ev.angle * 180) / Math.PI;
        if (ev.type === "start") {
            const token = findTokenById(ev.id);
            if (!token) {
                if (!missingReported.has(ev.id)) {
                    ui.notifications.info(`TUI-VTT: ${game.i18n.format("TUI-VTT.Notifications.NoTokenForPattern", { id: ev.id })}`);
                    missingReported.add(ev.id);
                }
                continue;
            }
            missingReported.delete(ev.id);
            // a finger drag of the same token is cancelled, the mini wins
            for (const [tid, tToken] of TouchTokens) {
                if (tToken.token?.id === token.id) { TouchTokens.delete(tid); tToken.cancel(); const t = Touches.get(tid); if (t) t.touchType = TouchType.Ghost; }
            }
            const pToken = new PatternToken(ev.id, token);
            PatternTokens.set(ev.id, pToken);
            pToken.setRotation(rotation);
            await pToken.update(client, clientToCanvas(client));
            debug("touchDetect", `Pattern ${ev.id} recognised (d=${ev.distance?.toFixed(2)} mm)`);
        } else if (ev.type === "move") {
            const pToken = PatternTokens.get(ev.id);
            if (!pToken || !client) continue;
            pToken.setRotation(rotation);
            await pToken.update(client, clientToCanvas(client));
        } else if (ev.type === "end") {
            const pToken = PatternTokens.get(ev.id);
            PatternTokens.delete(ev.id);
            if (pToken) await pToken.dropToken();
        }
    }
}

/** Tokens currently held by a mini or finger (used to avoid two inputs grabbing one token) */
function tokenInUse(token) {
    for (const p of PatternTokens.values()) if (p.token?.id === token.id) return true;
    for (const t of TouchTokens.values()) if (t.token?.id === token.id) return true;
    return false;
}

async function findTouchToken(id, coordinates, scaledCoordinates, e) {
    const token = findToken(scaledCoordinates);
    if (!token || tokenInUse(token)) return false;
    const tToken = new TouchToken(id, token);
    TouchTokens.set(id, tToken);
    const ok = await tToken.update(coordinates, scaledCoordinates, true, e);
    if (!ok) TouchTokens.delete(id);
    return ok;
}

// ---------------------------------------------------------------------------
// Two finger navigation (pan + pinch zoom)
// ---------------------------------------------------------------------------

function resetNavigation() {
    lastMiddlePoint = -1;
    zoomHistory = [];
}

function navigation(touch0, touch1) {
    if (Touches.size !== 2) { resetNavigation(); return; }
    const zoomFactor = Number(game.settings.get(moduleName, "zoomFactor"));
    const s0 = touch0.startCoord, s1 = touch1.startCoord;
    const c0 = touch0.getCoordinates(), c1 = touch1.getCoordinates();

    const startMiddle = { x: (s0.x + s1.x) / 2, y: (s0.y + s1.y) / 2 };
    const currentMiddle = { x: (c0.x + c1.x) / 2, y: (c0.y + c1.y) / 2 };

    const distanceStart = Math.hypot(s1.x - s0.x, s1.y - s0.y) / 100;
    if (zoomHistory.length > 20) zoomHistory.shift();
    zoomHistory.push(Math.hypot(c1.x - c0.x, c1.y - c0.y) / 100);
    const distance = zoomHistory.reduce((a, b) => a + b, 0) / zoomHistory.length;

    const difference = distance - distanceStart;
    let zoom = Math.abs(difference) < 1
        ? startZoom + Math.sign(difference) * difference * difference * zoomFactor
        : startZoom + difference * zoomFactor;
    zoom = Math.min(3, Math.max(0.1, zoom));

    if (lastMiddlePoint === -1) lastMiddlePoint = startMiddle;
    // screen pixels -> scene pixels at the current zoom
    const scale = canvas.stage.scale.x;
    const panX = canvas.stage.pivot.x + (lastMiddlePoint.x - currentMiddle.x) / scale;
    const panY = canvas.stage.pivot.y + (lastMiddlePoint.y - currentMiddle.y) / scale;
    canvas.pan({ x: panX, y: panY, scale: zoom });
    lastMiddlePoint = { ...currentMiddle };
}

// ---------------------------------------------------------------------------
// Taps (doors)
// ---------------------------------------------------------------------------

function genericTouch(type, coordinates, scaledCoordinates) {
    const element = document.elementFromPoint(coordinates.x, coordinates.y);
    if (element == null || element.id === "board" || element.closest?.("#board")) {
        if (type === "end") checkDoorClick(scaledCoordinates);
        else {
            canvas.tokens.releaseAll();
            debug("tapDetect", "Tapped on canvas, releasing all tokens");
        }
    }
}

function checkDoorClick(data) {
    for (const door of canvas.walls.doors) {
        const control = door.doorControl;
        if (!control) continue;
        const position = control.position;
        const hitArea = control.hitArea;
        const widthDifference = Math.abs(data.x - position.x - hitArea.width / 2);
        const heightDifference = Math.abs(data.y - position.y - hitArea.height / 2);
        if (widthDifference <= hitArea.width && heightDifference <= hitArea.height) {
            debug("tapDetect", "Door tapped");
            const event = { data: { originalEvent: { button: 0 } }, button: 0, stopPropagation: () => {} };
            try {
                control._onMouseDown(event);
            } catch (e) {
                // v12+: toggle the door state directly
                const ds = CONST.WALL_DOOR_STATES;
                const state = door.document.ds;
                if (state === ds.LOCKED) return;
                door.document.update({ ds: state === ds.CLOSED ? ds.OPEN : ds.CLOSED });
            }
        }
    }
}
