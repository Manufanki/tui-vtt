/**
 * Small helpers that paper over API differences between Foundry v10 and v13.
 */

/** jQuery or HTMLElement -> HTMLElement */
export function toElement(html) {
    if (!html) return null;
    if (html instanceof HTMLElement) return html;
    if (html[0] instanceof HTMLElement) return html[0];
    return null;
}

/** Centre of the grid space containing a point, as {x,y} */
export function gridCenter(x, y) {
    const grid = canvas.grid;
    if (typeof grid.getCenterPoint === "function") return grid.getCenterPoint({ x, y });
    const c = grid.getCenter(x, y);
    return { x: c[0], y: c[1] };
}

export function tokenCenter(token) {
    return token.center ?? token.getCenter(token.x, token.y);
}

export function refreshVision(token) {
    try {
        if (typeof token.initializeSources === "function") token.initializeSources();
        else token.updateSource?.({ noUpdateFog: false });
    } catch (e) { /* vision refresh is best effort */ }
}

/** Client (CSS px) -> canvas (scene px) coordinates */
export function clientToCanvas(p) {
    if (typeof canvas.canvasCoordinatesFromClient === "function") return canvas.canvasCoordinatesFromClient(p);
    const rect = canvas.app.view.getBoundingClientRect();
    const pt = new PIXI.Point(p.x - rect.left, p.y - rect.top);
    return canvas.stage.worldTransform.applyInverse(pt);
}

export const mergeObj = (...args) => (foundry?.utils?.mergeObject ?? globalThis.mergeObject)(...args);
