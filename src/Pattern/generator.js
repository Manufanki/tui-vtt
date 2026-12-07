/**
 * Pattern generator: Poisson disk sampling in the feature-vector space
 * (PTPG paper, Algorithm 1, incl. the shape-optimisation constraint (e)).
 * Framework free; lengths in mm.
 */
import { featureDistance, templateFromSides, minAltitudeFootSegment, makeTemplate, interiorAngles } from "./geometry.js";

export const DEFAULT_GENERATOR = {
    minSide: 12,          // l_min: smallest distance two legs can be told apart
    maxSide: 50,          // l_max: limited by the base of the mini
    distance: 6,          // r: minimum feature distance between two patterns (>= 3x expected touch error)
    minSideStd: 3,        // sigma: excludes (near) equilateral triangles
    minAngle: 20,         // extra: no sliver triangles (legs almost in a line occlude each other on IR frames)
    optimize: true,       // constraint (e): avoid near right triangles (marker loss on capacitive grids)
    pitch: 4,             // electrode pitch of the panel (mm)
    markerDiameter: 5,    // leg diameter (mm)
    attempts: 30,         // k in the paper
    runs: 10,             // sampling is random: keep the best of several runs
    seed: 1
};

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function std(v) {
    const m = (v[0] + v[1] + v[2]) / 3;
    return Math.sqrt(((v[0] - m) ** 2 + (v[1] - m) ** 2 + (v[2] - m) ** 2) / 3);
}

export function satisfiesShape(f, o) {
    const [a, b, c] = f;
    if (a < o.minSide || b < o.minSide || c < o.minSide) return false;       // (a)
    if (a > o.maxSide || b > o.maxSide || c > o.maxSide) return false;       // (a)
    if (a + b <= c || b + c <= a || a + c <= b) return false;                // triangle
    if (std(f) < o.minSideStd) return false;                                 // (c)
    if (o.minAngle && Math.min(...interiorAngles(f)) < o.minAngle) return false;
    if (o.optimize) {                                                        // (e)
        const t = templateFromSides(f);
        if (minAltitudeFootSegment(t.vertices) <= o.pitch + o.markerDiameter) return false;
    }
    return true;
}

function farEnough(f, samples, r) {
    for (const s of samples) if (featureDistance(f, s).distance < r) return false;
    return true;
}

function randomInShell(center, r, rand) {
    // random direction on the sphere, radius in [r, 2r]
    const u = rand() * 2 - 1, phi = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const rad = r * (1 + rand());
    return [center[0] + rad * s * Math.cos(phi), center[1] + rad * s * Math.sin(phi), center[2] + rad * u];
}

function sampleOnce(o, rand) {
    // Step 1: random initial vector
    let f0 = null;
    for (let i = 0; i < 20000 && !f0; i++) {
        const f = [0, 1, 2].map(() => o.minSide + rand() * (o.maxSide - o.minSide));
        if (satisfiesShape(f, o)) f0 = f;
    }
    if (!f0) return [];
    const samples = [f0];
    const cyc = f => [f, [f[1], f[2], f[0]], [f[2], f[0], f[1]]];
    const active = [...cyc(f0)];
    // Steps 2-4
    while (active.length) {
        const idx = Math.floor(rand() * active.length);
        const fi = active[idx];
        let accepted = false;
        for (let k = 0; k < o.attempts; k++) {
            const fk = randomInShell(fi, o.distance, rand);
            if (!satisfiesShape(fk, o)) continue;
            if (!farEnough(fk, samples, o.distance)) continue;
            samples.push(fk);
            active.push(...cyc(fk));
            accepted = true;
            break;
        }
        if (!accepted) active.splice(idx, 1);
    }
    return samples;
}

/**
 * Generate a set of side-length triples. Returns templates (mm) sorted by size.
 */
export function generatePatterns(options = {}) {
    const o = { ...DEFAULT_GENERATOR, ...options };
    const rand = mulberry32(o.seed || 1);
    let best = [];
    for (let run = 0; run < Math.max(1, o.runs); run++) {
        const s = sampleOnce(o, rand);
        if (s.length > best.length) best = s;
    }
    return best
        .map(f => f.map(x => Math.round(x * 10) / 10))
        .sort((p, q) => (p[0] + p[1] + p[2]) - (q[0] + q[1] + q[2]))
        .map((f, i) => templateFromSides(f, { id: i + 1, tolerance: Math.max(1.5, Math.round(o.distance * 0.4 * 10) / 10), source: "generated" }));
}

/**
 * Printable 1:1 SVG sheet (units: mm) with one circle per token showing the leg positions.
 * Vertex 0 is marked as "front" (rotation 0 = token faces from the centre towards vertex 0).
 */
export function patternsToSvg(templates, { baseDiameter = 50, markerDiameter = 8, columns = 4, title = "TUI VTT token patterns" } = {}) {
    const cell = baseDiameter + 12;
    const rows = Math.ceil(templates.length / columns);
    const w = columns * cell + 10, h = rows * cell + 22;
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    let body = "";
    templates.forEach((t, n) => {
        const cx = 5 + (n % columns) * cell + cell / 2;
        const cy = 18 + Math.floor(n / columns) * cell + cell / 2;
        body += `<g transform="translate(${cx.toFixed(2)},${cy.toFixed(2)})">`;
        body += `<circle r="${baseDiameter / 2}" fill="none" stroke="#999" stroke-width="0.3"/>`;
        body += `<line x1="-2" y1="0" x2="2" y2="0" stroke="#999" stroke-width="0.2"/><line x1="0" y1="-2" x2="0" y2="2" stroke="#999" stroke-width="0.2"/>`;
        const v = t.vertices;
        body += `<polygon points="${v.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")}" fill="none" stroke="#555" stroke-width="0.25" stroke-dasharray="1,1"/>`;
        v.forEach((p, i) => {
            body += `<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${markerDiameter / 2}" fill="${i === 0 ? "#c33" : "#333"}" fill-opacity="0.85"/>`;
            body += `<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="0.6" fill="#fff"/>`;
        });
        body += `<text y="${(baseDiameter / 2 + 4.5).toFixed(2)}" font-size="3.2" text-anchor="middle" font-family="sans-serif">#${esc(t.id)}  ${t.sides.map(s => s.toFixed(1)).join(" / ")} mm</text>`;
        body += `</g>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">
<text x="5" y="8" font-size="4" font-family="sans-serif">${esc(title)} - print at 100% (no scaling). Red leg = front (vertex 0). Leg diameter ${markerDiameter} mm.</text>
<line x1="5" y1="11" x2="55" y2="11" stroke="#000" stroke-width="0.4"/><text x="57" y="12" font-size="3" font-family="sans-serif">50 mm check</text>
${body}
</svg>`;
}

export { makeTemplate };
