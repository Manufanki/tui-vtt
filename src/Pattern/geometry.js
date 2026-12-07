/**
 * Pure geometry for triangular (3-marker) patterns, following
 * "PTPG: A Poisson Triangular Pattern Generator for Tokens on Tangible Surfaces"
 * (Huang et al., IEEE Access 2020).
 *
 * Everything here is framework-free (no Foundry globals) so it can be unit tested in node.
 * All lengths are in millimetres unless stated otherwise.
 *
 * Template format (what is stored in the `patternSetup` setting):
 * {
 *   id: number,              // pattern id, matched against the token flag
 *   name: string,            // optional label
 *   vertices: [{x,y}x3],     // vertex positions relative to the centroid, sorted counter-clockwise (screen coords, y down)
 *   sides: [a,b,c],          // |v0v1|, |v1v2|, |v2v0|  (the paper's feature vector f)
 *   tolerance: number,       // max feature distance (mm) that still counts as a match
 *   rotationOffset: number,  // degrees added to the measured rotation
 *   jitter: number           // side length std. dev. measured while recording (mm), informational
 * }
 */

export const TAU = Math.PI * 2;

export function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
}

export function centroid(points) {
    let x = 0, y = 0;
    for (const p of points) { x += p.x; y += p.y; }
    return { x: x / points.length, y: y / points.length };
}

export function rotate(v, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

/** Wrap an angle to (-PI, PI] */
export function wrapAngle(a) {
    a = (a + Math.PI) % TAU;
    if (a < 0) a += TAU;
    return a - Math.PI;
}

/**
 * Sort three points counter-clockwise (paper Fig. 1a). Uses the sign of the
 * cross product, so it is exact and does not depend on where atan2 wraps.
 * Returns the sorted points plus the index mapping into the input array.
 */
export function sortCCW(points) {
    const [a, b, c] = points;
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    // In screen coordinates (y down) a positive cross product means clockwise on screen;
    // the exact convention does not matter as long as it is used consistently.
    const order = cross >= 0 ? [0, 1, 2] : [0, 2, 1];
    return { points: order.map(i => points[i]), order };
}

export function sideLengths(sorted) {
    return [dist(sorted[0], sorted[1]), dist(sorted[1], sorted[2]), dist(sorted[2], sorted[0])];
}

/**
 * Paper eq. (1): distance between two feature vectors as the minimum L2 norm over the
 * three cyclic (equivalent) arrangements.
 * Returns {distance, shift} where observed side (k+shift)%3 corresponds to template side k,
 * i.e. observed vertex (i+shift)%3 corresponds to template vertex i.
 */
export function featureDistance(observedSides, templateSides) {
    let best = { distance: Infinity, shift: 0 };
    for (let s = 0; s < 3; s++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) {
            const d = observedSides[(k + s) % 3] - templateSides[k];
            sum += d * d;
        }
        const d = Math.sqrt(sum);
        if (d < best.distance) best = { distance: d, shift: s };
    }
    return best;
}

/**
 * Build a template from three points (mm). The points are sorted CCW and stored relative to the centroid.
 */
export function makeTemplate(points, extra = {}) {
    const { points: sorted } = sortCCW(points);
    const c = centroid(sorted);
    const vertices = sorted.map(p => ({ x: p.x - c.x, y: p.y - c.y }));
    return {
        id: extra.id ?? -1,
        name: extra.name ?? "",
        vertices,
        sides: sideLengths(vertices),
        tolerance: extra.tolerance ?? 3,
        rotationOffset: extra.rotationOffset ?? 0,
        jitter: extra.jitter ?? 0,
        source: extra.source ?? "recorded"
    };
}

/**
 * Build a template from three side lengths (a = |v0v1|, b = |v1v2|, c = |v2v0|).
 * Used for generated patterns.
 */
export function templateFromSides(sides, extra = {}) {
    const [a, b, c] = sides;
    // v0 at origin, v1 on +x axis, v2 from the law of cosines
    const v0 = { x: 0, y: 0 };
    const v1 = { x: a, y: 0 };
    const x = (a * a + c * c - b * b) / (2 * a);
    const y = Math.sqrt(Math.max(0, c * c - x * x));
    const v2 = { x, y };
    const t = makeTemplate([v0, v1, v2], extra);
    return t;
}

/**
 * Least-squares rotation (2D Procrustes) that maps template vertices onto observed
 * centred points, using a given vertex correspondence (shift).
 */
export function solveRotation(templateVertices, observedCentered, shift) {
    let sumCross = 0, sumDot = 0;
    for (let i = 0; i < 3; i++) {
        const v = templateVertices[i];
        const q = observedCentered[(i + shift) % 3];
        sumDot += v.x * q.x + v.y * q.y;
        sumCross += v.x * q.y - v.y * q.x;
    }
    return Math.atan2(sumCross, sumDot);
}

/**
 * Describe three observed points (mm): sorted points, centroid and side lengths.
 */
export function describeTriangle(points) {
    const { points: sorted, order } = sortCCW(points);
    const center = centroid(sorted);
    const centered = sorted.map(p => ({ x: p.x - center.x, y: p.y - center.y }));
    return { sorted, order, center, centered, sides: sideLengths(sorted) };
}

/**
 * Match three observed points against a list of templates.
 * Returns the best match plus the runner-up distance (for an ambiguity check), or null.
 *  {template, distance, secondDistance, shift, angle, center, vertexOrder}
 *  vertexOrder[i] = index into `points` that corresponds to template vertex i.
 */
export function matchTriangle(points, templates) {
    const tri = describeTriangle(points);
    let best = null;
    let secondDistance = Infinity;
    for (const t of templates) {
        if (!t || !t.sides) continue;
        const { distance, shift } = featureDistance(tri.sides, t.sides);
        if (!best || distance < best.distance) {
            if (best) secondDistance = Math.min(secondDistance, best.distance);
            best = { template: t, distance, shift };
        } else if (distance < secondDistance) {
            secondDistance = distance;
        }
    }
    if (!best) return null;
    const angle = solveRotation(best.template.vertices, tri.centered, best.shift);
    const vertexOrder = [0, 1, 2].map(i => tri.order[(i + best.shift) % 3]);
    return { ...best, secondDistance, angle, center: tri.center, sides: tri.sides, vertexOrder };
}

/**
 * Accept/reject rule for a match:
 *  - feature distance below the template tolerance
 *  - not ambiguous: the runner-up must be clearly worse (paper constraint (b) at runtime)
 */
export function isConfidentMatch(match, { ambiguityMargin = 0.5 } = {}) {
    if (!match) return false;
    const tol = match.template.tolerance ?? 3;
    if (match.distance > tol) return false;
    if (match.secondDistance - match.distance < ambiguityMargin * tol) return false;
    return true;
}

/**
 * Pose of a known template from two of its vertices (rigid transform, marker-loss case).
 * pa / pb are observed positions of template vertices ia / ib.
 */
export function poseFromTwo(template, ia, pa, ib, pb) {
    const va = template.vertices[ia], vb = template.vertices[ib];
    const angle = Math.atan2(pb.y - pa.y, pb.x - pa.x) - Math.atan2(vb.y - va.y, vb.x - va.x);
    const rva = rotate(va, angle), rvb = rotate(vb, angle);
    // average both anchors to halve the noise
    const center = {
        x: ((pa.x - rva.x) + (pb.x - rvb.x)) / 2,
        y: ((pa.y - rva.y) + (pb.y - rvb.y)) / 2
    };
    const expected = dist(va, vb);
    const observed = dist(pa, pb);
    return { angle: wrapAngle(angle), center, error: Math.abs(observed - expected) };
}

/** Pose from one vertex, keeping a previous rotation. */
export function poseFromOne(template, i, p, angle) {
    const rv = rotate(template.vertices[i], angle);
    return { angle, center: { x: p.x - rv.x, y: p.y - rv.y }, error: 0 };
}

/** World position of template vertex i for a pose. */
export function vertexPosition(template, i, pose) {
    const rv = rotate(template.vertices[i], pose.angle);
    return { x: pose.center.x + rv.x, y: pose.center.y + rv.y };
}

function std(values) {
    const m = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(values.reduce((a, b) => a + (b - m) * (b - m), 0) / values.length);
}

/**
 * Paper constraint (e): the feet of the three altitudes must not come too close to
 * the vertices, otherwise two markers can couple to the same electrode row/column at some
 * orientation and one marker disappears (marker-loss problem). Returns the smallest of the
 * six segment lengths AF, BF, BD, CD, AE, CE (mm).
 */
export function minAltitudeFootSegment(vertices) {
    let min = Infinity;
    for (let i = 0; i < 3; i++) {
        // altitude from vertex i onto the opposite side (j,k)
        const p = vertices[i], a = vertices[(i + 1) % 3], b = vertices[(i + 2) % 3];
        const abx = b.x - a.x, aby = b.y - a.y;
        const len2 = abx * abx + aby * aby;
        const t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
        const len = Math.sqrt(len2);
        // signed distances of the foot from both ends of the side
        const fa = Math.abs(t * len);
        const fb = Math.abs((1 - t) * len);
        min = Math.min(min, fa, fb);
    }
    return min;
}

/** Interior angles in degrees */
export function interiorAngles(sides) {
    const [a, b, c] = sides; // a=|v0v1| b=|v1v2| c=|v2v0|
    const ang = (opp, s1, s2) => Math.acos(Math.max(-1, Math.min(1, (s1 * s1 + s2 * s2 - opp * opp) / (2 * s1 * s2)))) * 180 / Math.PI;
    return [ang(b, a, c), ang(c, a, b), ang(a, b, c)]; // at v0, v1, v2
}

export const DEFAULT_QUALITY = {
    minSide: 10,      // l_min (mm)
    maxSide: 80,      // l_max (mm)
    minSideStd: 3,    // sigma (mm) - near-equilateral triangles have ambiguous orientation
    minAngle: 20,     // degrees - sliver triangles: legs almost in one line
    pitch: 4,         // electrode pitch of the touch panel (mm)
    markerDiameter: 5 // leg/marker diameter (mm)
};

/**
 * Check a template against the PTPG constraints and against the other templates.
 * Returns a list of {level: 'error'|'warn'|'info', code, message}.
 */
export function qualityReport(template, others = [], opts = {}) {
    const o = { ...DEFAULT_QUALITY, ...opts };
    const issues = [];
    const sides = template.sides;
    if (!sides || sides.some(s => !(s > 0))) {
        issues.push({ level: "error", code: "empty", message: "Not recorded yet." });
        return issues;
    }
    const minS = Math.min(...sides), maxS = Math.max(...sides);
    if (minS < o.minSide) issues.push({ level: "warn", code: "short", message: `Shortest side ${minS.toFixed(1)} mm is below ${o.minSide} mm: legs may merge into one touch.` });
    if (maxS > o.maxSide) issues.push({ level: "warn", code: "long", message: `Longest side ${maxS.toFixed(1)} mm exceeds ${o.maxSide} mm.` });
    if (std(sides) < o.minSideStd) issues.push({ level: "warn", code: "equilateral", message: `Almost equilateral (side std. ${std(sides).toFixed(1)} mm < ${o.minSideStd} mm): rotation is ambiguous.` });
    const minAngle = Math.min(...interiorAngles(sides));
    if (o.minAngle && minAngle < o.minAngle) issues.push({ level: "warn", code: "sliver", message: `Very flat (smallest angle ${minAngle.toFixed(0)}° < ${o.minAngle}°): legs almost in one line can hide each other on IR frames and give a noisy rotation.` });
    const foot = minAltitudeFootSegment(template.vertices);
    if (foot < o.pitch + o.markerDiameter) issues.push({ level: "warn", code: "markerloss", message: `Close to a right triangle (min. foot segment ${foot.toFixed(1)} mm < pitch + marker ${(o.pitch + o.markerDiameter).toFixed(0)} mm): a leg can vanish at some angles on capacitive screens.` });
    for (const other of others) {
        if (other === template || !other?.sides || other.sides.some(s => !(s > 0))) continue;
        const d = featureDistance(template.sides, other.sides).distance;
        const needed = (template.tolerance ?? 3) + (other.tolerance ?? 3);
        if (d < needed) issues.push({ level: d < Math.max(template.tolerance ?? 3, other.tolerance ?? 3) ? "error" : "warn", code: "conflict", other: other.id, message: `Only ${d.toFixed(1)} mm away from pattern #${other.id} (needs > ${needed.toFixed(1)} mm).` });
    }
    return issues;
}

/**
 * Convert a legacy (v1.0) template stored in screen pixels into the new mm format.
 */
export function migrateLegacyTemplate(old, pxPerMm) {
    if (!old) return null;
    if (old.vertices && old.sides) return old; // already new format
    const verts = old.sortedVertices ?? [];
    const valid = verts.length === 3 && verts.every(v => Number.isFinite(v?.x) && Number.isFinite(v?.y));
    const id = Number(old.id);
    const tolPx = Number(old.detectionThreshold);
    const extra = {
        id: Number.isFinite(id) ? id : -1,
        tolerance: Number.isFinite(tolPx) && tolPx > 0 ? Math.min(10, Math.max(1.5, tolPx / pxPerMm)) : 3,
        source: "legacy"
    };
    if (!valid || sideLengths(verts).some(s => !(s > 0))) {
        return { ...makeTemplate([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }], extra), sides: [0, 0, 0] };
    }
    return makeTemplate(verts.map(v => ({ x: v.x / pxPerMm, y: v.y / pxPerMm })), extra);
}
