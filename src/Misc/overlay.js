/**
 * Screen overlays drawn in client (CSS px) space, on top of everything:
 *  - "debug": transparent, click-through; shows touches, recognised minis and predicted legs
 *  - "test":  dimmed full-screen touch test with live statistics and a close button
 *  - recording overlay used while capturing a new pattern
 */
const SVG_NS = "http://www.w3.org/2000/svg";
const color = id => `hsl(${(Number(id) * 67) % 360} 85% 55%)`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function el(tag, attrs = {}, parent) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent?.appendChild(e);
    return e;
}

export class TouchOverlay {
    constructor() {
        this.mode = "off";
        this.root = null;
        this.svg = null;
        this.info = null;
        this.lastDraw = 0;
    }

    setMode(mode) {
        if (mode === this.mode) return;
        this.mode = mode;
        this.root?.remove();
        this.root = null;
        if (mode === "off") return;
        this.root = document.createElement("div");
        this.root.className = `tui-overlay tui-overlay-${mode}`;
        this.svg = el("svg", { class: "tui-overlay-svg" });
        this.root.appendChild(this.svg);
        if (mode === "test") {
            this.info = document.createElement("div");
            this.info.className = "tui-overlay-info";
            this.root.appendChild(this.info);
            const close = document.createElement("button");
            close.type = "button";
            close.className = "tui-overlay-close";
            close.innerHTML = `<i class="fas fa-times"></i> ${game.i18n.localize("TUI-VTT.Overlay.Close")}`;
            close.addEventListener("click", () => this.setMode(this.previousMode ?? "off"));
            this.root.appendChild(close);
        }
        document.body.appendChild(this.root);
    }

    openTest() {
        this.previousMode = this.mode === "test" ? this.previousMode : this.mode;
        this.setMode("off");
        this.setMode("test");
    }

    draw(snapshot, pxPerMm) {
        if (this.mode === "off" || !this.svg) return;
        const now = performance.now();
        if (now - this.lastDraw < 30) return;
        this.lastDraw = now;
        const k = pxPerMm;
        const svg = this.svg;
        while (svg.firstChild) svg.firstChild.remove();
        const legR = 5 * k;
        for (const tr of snapshot.tracks) {
            const c = color(tr.id);
            if (tr.predicted) {
                el("polygon", { points: tr.predicted.map(p => `${p.x * k},${p.y * k}`).join(" "), fill: c, "fill-opacity": 0.15, stroke: c, "stroke-width": 3, "stroke-dasharray": tr.legCount < 3 ? "8 6" : "none" }, svg);
                tr.predicted.forEach((p, i) => {
                    if (tr.legs[i] === null) el("circle", { cx: p.x * k, cy: p.y * k, r: legR, fill: "none", stroke: c, "stroke-width": 2, "stroke-dasharray": "4 4" }, svg);
                });
                if (tr.pose) {
                    const cx = tr.pose.center.x * k, cy = tr.pose.center.y * k;
                    const ax = cx + Math.cos(tr.pose.angle) * 12 * k, ay = cy + Math.sin(tr.pose.angle) * 12 * k;
                    el("line", { x1: cx, y1: cy, x2: ax, y2: ay, stroke: c, "stroke-width": 3 }, svg);
                    const label = el("text", { x: cx, y: cy - 16 * k, class: "tui-overlay-label", fill: c }, svg);
                    label.textContent = `#${tr.id}  ${tr.legCount}/3  d=${(tr.distance ?? 0).toFixed(1)}/${(tr.tolerance ?? 0).toFixed(1)} mm`;
                }
            }
        }
        for (const t of snapshot.touches) {
            const fill = typeof t.owner === "number" ? color(t.owner) : t.owner === "ghost" ? "#888" : "#fff";
            el("circle", { cx: t.p.x * k, cy: t.p.y * k, r: legR * 0.7, fill, "fill-opacity": 0.8, stroke: "#000", "stroke-width": 1.5 }, svg);
        }
        if (this.info) {
            const max = navigator.maxTouchPoints || "?";
            const free = snapshot.touches.filter(t => t.owner === null).length;
            const ghosts = snapshot.touches.filter(t => t.owner === "ghost").length;
            this.info.innerHTML = `
                <b>${game.i18n.localize("TUI-VTT.Overlay.TestTitle")}</b><br>
                ${game.i18n.localize("TUI-VTT.Overlay.Touches")}: ${snapshot.touches.length} / ${esc(max)}
                (${game.i18n.localize("TUI-VTT.Overlay.Free")} ${free}, ${game.i18n.localize("TUI-VTT.Overlay.Ghosts")} ${ghosts})<br>
                ${game.i18n.localize("TUI-VTT.Overlay.Minis")}: ${snapshot.tracks.map(t => `<span style="color:${color(t.id)}">#${t.id} (${t.legCount}/3)</span>`).join(", ") || "-"}
                ${snapshot.pending ? `<br>${game.i18n.localize("TUI-VTT.Overlay.Pending")}: ${snapshot.pending}` : ""}`;
        }
    }
}

/**
 * Full-screen overlay used while recording a pattern.
 */
export class RecordingOverlay {
    constructor({ title, onCancel }) {
        this.root = document.createElement("div");
        this.root.className = "tui-overlay tui-overlay-record";
        this.root.innerHTML = `
            <div class="tui-record-panel">
                <h2><i class="fas fa-fingerprint"></i> ${esc(title)}</h2>
                <p class="tui-record-msg"></p>
                <div class="tui-progress"><div class="tui-progress-bar" style="width:0%"></div></div>
                <p class="tui-record-stats"></p>
                <button type="button" class="tui-record-cancel"><i class="fas fa-times"></i> ${game.i18n.localize("Cancel")}</button>
            </div>`;
        this.svg = el("svg", { class: "tui-overlay-svg" });
        this.root.prepend(this.svg);
        this.root.querySelector(".tui-record-cancel").addEventListener("click", () => onCancel?.());
        document.body.appendChild(this.root);
    }

    update({ points = [], pxPerMm, progress = 0, message = "", stats = "" }) {
        const k = pxPerMm;
        while (this.svg.firstChild) this.svg.firstChild.remove();
        if (points.length === 3) el("polygon", { points: points.map(p => `${p.x * k},${p.y * k}`).join(" "), fill: "rgba(80,200,120,0.2)", stroke: "#5c8", "stroke-width": 3 }, this.svg);
        for (const p of points) el("circle", { cx: p.x * k, cy: p.y * k, r: 4 * k, fill: points.length === 3 ? "#5c8" : "#e95", stroke: "#000", "stroke-width": 1.5 }, this.svg);
        this.root.querySelector(".tui-record-msg").textContent = message;
        this.root.querySelector(".tui-record-stats").textContent = stats;
        this.root.querySelector(".tui-progress-bar").style.width = `${Math.round(progress * 100)}%`;
    }

    close() { this.root.remove(); }
}
