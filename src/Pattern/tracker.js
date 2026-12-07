/**
 * Robust multi-token tracker for triangular patterns.
 *
 * Adds what the PTPG paper leaves to the application and what large touch tables need:
 *  - recognition only among touches that are not already used by another mini
 *  - a confirmation delay (shape must stay rigid for `confirmMs`) to reject fingers
 *  - ambiguity rejection (best match must be clearly better than the second best)
 *  - 2-leg / 1-leg tracking with a rigid transform when a marker drops out (marker loss)
 *  - re-acquisition of a lost leg when a new touch appears where the leg is predicted
 *  - a grace period so short touch drop-outs do not drop/pick up the token
 *  - duplicate/ghost touch suppression next to existing legs
 *  - One Euro smoothing of position and rotation
 *
 * Framework free. All coordinates in mm (the Foundry glue converts from CSS pixels).
 */
import { matchTriangle, isConfidentMatch, dist, centroid, poseFromTwo, poseFromOne, vertexPosition, wrapAngle, makeTemplate, describeTriangle, featureDistance, solveRotation, rotate } from "./geometry.js";

export const DEFAULT_TRACKER = {
    confirmMs: 80,
    graceMs: 400,
    reacquireRadius: 6,
    duplicateRadius: 2.5,
    deformFactor: 2.5,
    ambiguityMargin: 0.5,
    maxTouches: 24,
    smoothing: true,
    minCutoff: 1.5,   // Hz
    beta: 0.05,
    dCutoff: 1.0
};

class LowPass {
    constructor() { this.y = null; }
    filter(x, alpha) { this.y = this.y === null ? x : alpha * x + (1 - alpha) * this.y; return this.y; }
}

/** One Euro filter (Casiez et al. 2012), timestamps in ms */
export class OneEuro {
    constructor({ minCutoff = 1.5, beta = 0.05, dCutoff = 1.0 } = {}) {
        this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
        this.x = new LowPass(); this.dx = new LowPass(); this.t = null;
    }
    static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
    filter(value, t) {
        if (this.t === null) { this.t = t; this.dx.filter(0, 1); return this.x.filter(value, 1); }
        const dt = Math.max(1e-3, (t - this.t) / 1000);
        this.t = t;
        const prev = this.x.y;
        const d = (value - prev) / dt;
        const ed = this.dx.filter(d, OneEuro.alpha(this.dCutoff, dt));
        const cutoff = this.minCutoff + this.beta * Math.abs(ed);
        return this.x.filter(value, OneEuro.alpha(cutoff, dt));
    }
    reset() { this.x = new LowPass(); this.dx = new LowPass(); this.t = null; }
}

export class PatternTracker {
    constructor(options = {}) {
        this.o = { ...DEFAULT_TRACKER, ...options };
        this.templates = [];
        this.touches = new Map();      // id -> {id, p, start, last, owner}
        this.tracks = new Map();       // patternId -> track
        this.pendingSince = new Map(); // "a,b,c" -> time
    }

    setOptions(options) { this.o = { ...this.o, ...options }; }

    setTemplates(templates) {
        this.templates = (templates ?? []).filter(t => t && t.sides && t.sides.every(s => s > 0) && Number.isFinite(Number(t.id)) && Number(t.id) >= 0);
        const ids = new Set(this.templates.map(t => Number(t.id)));
        for (const [key, track] of this.tracks) {
            const t = this.templates.find(x => Number(x.id) === key);
            if (t) track.template = t;
            else if (!ids.has(key)) this._release(track);
        }
        this._lengthRange();
    }

    _lengthRange() {
        let min = Infinity, max = 0;
        for (const t of this.templates) {
            const tol = t.tolerance ?? 3;
            min = Math.min(min, ...t.sides.map(s => s - 2 * tol));
            max = Math.max(max, ...t.sides.map(s => s + 2 * tol));
        }
        this.minLen = min; this.maxLen = max;
    }

    // ---- touch input -------------------------------------------------------

    touchDown(id, p, t) {
        const touch = { id, p: { ...p }, start: t, last: t, owner: null };
        // Duplicate / ghost suppression: a new touch on top of an existing leg
        for (const other of this.touches.values()) {
            if (other.id === id || other.owner === null || other.owner === "ghost") continue;
            if (dist(other.p, p) < this.o.duplicateRadius) { touch.owner = "ghost"; break; }
        }
        this.touches.set(id, touch);
        return touch;
    }

    touchMove(id, p, t) {
        const touch = this.touches.get(id);
        if (!touch) return this.touchDown(id, p, t);
        touch.p = { ...p }; touch.last = t;
        return touch;
    }

    touchUp(id, t) {
        const touch = this.touches.get(id);
        if (!touch) return;
        this.touches.delete(id);
        if (typeof touch.owner === "number") {
            const track = this.tracks.get(touch.owner);
            if (track) {
                const i = track.legs.indexOf(id);
                if (i >= 0) track.legs[i] = null;
                track.legLostAt[i] = t;
            }
        }
    }

    /** Remove touches the browser no longer reports (missed touchend / touchcancel). */
    sync(activeIds, t) {
        const active = new Set(activeIds);
        for (const id of [...this.touches.keys()]) if (!active.has(id)) this.touchUp(id, t);
    }

    clear() {
        this.touches.clear(); this.tracks.clear(); this.pendingSince.clear();
    }

    /** Owner of a touch: null (free), "ghost", or a pattern id */
    ownerOf(id) { return this.touches.get(id)?.owner ?? null; }

    freeTouches() {
        return [...this.touches.values()].filter(t => t.owner === null);
    }

    // ---- main update -------------------------------------------------------

    update(t) {
        const events = [];
        this._maintainTracks(t, events);
        this._reacquire(t, events);
        this._detect(t, events);
        for (const track of this.tracks.values()) this._updatePose(track, t, events);
        this._expire(t, events);
        return events;
    }

    _legs(track) {
        const out = [];
        track.legs.forEach((id, i) => { if (id !== null && this.touches.has(id)) out.push({ i, touch: this.touches.get(id) }); });
        return out;
    }

    /** Detach legs that no longer fit the rigid shape (e.g. a finger that got merged in). */
    _maintainTracks(t) {
        for (const track of this.tracks.values()) {
            const legs = this._legs(track);
            if (legs.length < 2) continue;
            const tol = (track.template.tolerance ?? 3) * this.o.deformFactor;
            const bad = new Map();
            for (let a = 0; a < legs.length; a++) for (let b = a + 1; b < legs.length; b++) {
                const la = legs[a], lb = legs[b];
                const expected = dist(track.template.vertices[la.i], track.template.vertices[lb.i]);
                if (Math.abs(dist(la.touch.p, lb.touch.p) - expected) > tol) {
                    bad.set(la.i, (bad.get(la.i) ?? 0) + 1);
                    bad.set(lb.i, (bad.get(lb.i) ?? 0) + 1);
                }
            }
            if (!bad.size) continue;
            if (legs.length === 3) {
                // the outlier is the leg involved in two bad pairs; if all three are bad drop the newest
                let worst = [...bad.entries()].filter(([, n]) => n >= 2).map(([i]) => i);
                if (!worst.length) continue; // single bad pair with 3 legs is not decidable, wait
                if (worst.length > 1) worst = [legs.filter(l => worst.includes(l.i)).sort((x, y) => y.touch.start - x.touch.start)[0].i];
                this._detachLeg(track, worst[0], t);
            } else {
                // two legs that disagree: keep the older one
                const newest = legs.sort((x, y) => y.touch.start - x.touch.start)[0];
                this._detachLeg(track, newest.i, t);
            }
        }
    }

    _detachLeg(track, i, t) {
        const id = track.legs[i];
        const touch = this.touches.get(id);
        if (touch) touch.owner = null;
        track.legs[i] = null;
        track.legLostAt[i] = t;
    }

    /** A new free touch close to a predicted missing leg position is attached to that leg. */
    _reacquire(t) {
        for (const track of this.tracks.values()) {
            if (!track.pose || track.legs.every(l => l !== null)) continue;
            for (let i = 0; i < 3; i++) {
                if (track.legs[i] !== null) continue;
                const predicted = vertexPosition(track.template, i, track.pose);
                let best = null, bestD = this.o.reacquireRadius;
                for (const touch of this.touches.values()) {
                    if (touch.owner !== null) continue;
                    const d = dist(touch.p, predicted);
                    if (d < bestD) { bestD = d; best = touch; }
                }
                if (best) { best.owner = track.id; track.legs[i] = best.id; }
            }
        }
    }

    /** Find new patterns among free touches (paper Sec. III-B, plus confirmation + ambiguity checks). */
    _detect(t, events) {
        if (!this.templates.length) { this.pendingSince.clear(); return; }
        const free = this.freeTouches().slice(0, this.o.maxTouches);
        const seen = new Set();
        const candidates = [];
        if (free.length >= 3) {
            for (let a = 0; a < free.length - 2; a++) {
                for (let b = a + 1; b < free.length - 1; b++) {
                    const dab = dist(free[a].p, free[b].p);
                    if (dab < this.minLen || dab > this.maxLen) continue;
                    for (let c = b + 1; c < free.length; c++) {
                        const dbc = dist(free[b].p, free[c].p), dca = dist(free[c].p, free[a].p);
                        if (dbc < this.minLen || dbc > this.maxLen || dca < this.minLen || dca > this.maxLen) continue;
                        const tri = [free[a], free[b], free[c]];
                        const m = matchTriangle(tri.map(x => x.p), this.templates);
                        if (!isConfidentMatch(m, { ambiguityMargin: this.o.ambiguityMargin })) continue;
                        const key = tri.map(x => x.id).sort((x, y) => x - y).join(",");
                        seen.add(key);
                        if (!this.pendingSince.has(key)) this.pendingSince.set(key, t);
                        candidates.push({ key, tri, m, score: m.distance / (m.template.tolerance ?? 3) });
                    }
                }
            }
        }
        for (const key of [...this.pendingSince.keys()]) if (!seen.has(key)) this.pendingSince.delete(key);

        // Greedy global assignment, best normalised score first. One instance per pattern id.
        candidates.sort((x, y) => x.score - y.score);
        const used = new Set();
        for (const c of candidates) {
            if (c.tri.some(x => used.has(x.id))) continue;
            if (t - this.pendingSince.get(c.key) < this.o.confirmMs) { c.tri.forEach(x => used.add(x.id)); continue; }
            const id = Number(c.m.template.id);
            const existing = this.tracks.get(id);
            if (existing && this._legs(existing).length === 3) continue; // already fully tracked elsewhere
            c.tri.forEach(x => used.add(x.id));
            this.pendingSince.delete(c.key);
            const legs = c.m.vertexOrder.map(k => c.tri[k].id);
            if (existing) {
                // resume (lost or partial track): free its old legs and take the new ones
                for (const l of existing.legs) if (l !== null && this.touches.has(l)) this.touches.get(l).owner = null;
                existing.legs = legs;
                existing.lostAt = null;
                existing.fewLegsSince = null;
            } else {
                this.tracks.set(id, {
                    id, template: c.m.template, legs, legLostAt: [null, null, null],
                    pose: null, smoothed: null, started: false, lostAt: null, fewLegsSince: null,
                    distance: c.m.distance,
                    fx: new OneEuro(this.o), fy: new OneEuro(this.o), fa: new OneEuro(this.o), unwrapped: null
                });
            }
            for (const l of legs) this.touches.get(l).owner = id;
            this.tracks.get(id).distance = c.m.distance;
        }
    }

    _updatePose(track, t, events) {
        const legs = this._legs(track);
        const tpl = track.template;
        let pose = null;
        if (legs.length === 3) {
            const pts = [0, 1, 2].map(i => this.touches.get(track.legs[i]).p);
            const c = centroid(pts);
            const q = pts.map(p => ({ x: p.x - c.x, y: p.y - c.y }));
            pose = { center: c, angle: solveRotation(tpl.vertices, q, 0) };
            const sides = [dist(pts[0], pts[1]), dist(pts[1], pts[2]), dist(pts[2], pts[0])];
            track.distance = Math.sqrt(sides.reduce((s, v, k) => s + (v - tpl.sides[k]) ** 2, 0));
        } else if (legs.length === 2) {
            pose = poseFromTwo(tpl, legs[0].i, legs[0].touch.p, legs[1].i, legs[1].touch.p);
        } else if (legs.length === 1 && track.pose) {
            pose = poseFromOne(tpl, legs[0].i, legs[0].touch.p, track.pose.angle);
        }
        track.legCount = legs.length;
        if (legs.length < 2) { if (track.fewLegsSince === null) track.fewLegsSince = t; }
        else track.fewLegsSince = null;
        if (!pose) { if (track.lostAt === null) track.lostAt = t; return; }
        track.lostAt = null;
        track.pose = pose;

        // smoothing (angle is unwrapped so the filter never jumps across +-180 deg)
        let angle = pose.angle;
        if (track.unwrapped !== null) angle = track.unwrapped + wrapAngle(angle - track.unwrapped);
        track.unwrapped = angle;
        const out = this.o.smoothing
            ? { center: { x: track.fx.filter(pose.center.x, t), y: track.fy.filter(pose.center.y, t) }, angle: track.fa.filter(angle, t) }
            : { center: pose.center, angle };
        const prev = track.smoothed;
        track.smoothed = out;
        const offset = ((tpl.rotationOffset ?? 0) * Math.PI) / 180;
        const ev = { id: track.id, center: out.center, angle: wrapAngle(out.angle + offset), legs: legs.length, distance: track.distance };
        if (!track.started) {
            track.started = true;
            events.push({ type: "start", ...ev });
        } else if (!prev || Math.abs(prev.center.x - out.center.x) > 0.05 || Math.abs(prev.center.y - out.center.y) > 0.05 || Math.abs(prev.angle - out.angle) > 0.002) {
            events.push({ type: "move", ...ev });
        }
    }

    _expire(t, events) {
        for (const track of [...this.tracks.values()]) {
            const lost = track.lostAt !== null && t - track.lostAt >= this.o.graceMs;
            const weak = track.fewLegsSince !== null && t - track.fewLegsSince >= this.o.graceMs;
            if (!lost && !weak) continue;
            // a lone remaining leg of a lifted mini must not turn into a finger tap
            for (const l of track.legs) if (l !== null && this.touches.has(l)) this.touches.get(l).owner = "ghost";
            this._release(track, events);
        }
    }

    _release(track, events) {
        this.tracks.delete(track.id);
        for (const l of track.legs) {
            const touch = l !== null ? this.touches.get(l) : null;
            if (touch && touch.owner === track.id) touch.owner = null;
        }
        if (track.started && events) {
            const s = track.smoothed ?? track.pose;
            const offset = ((track.template.rotationOffset ?? 0) * Math.PI) / 180;
            events.push({ type: "end", id: track.id, center: s?.center, angle: s ? wrapAngle(s.angle + offset) : 0, legs: 0 });
        }
    }

    /** Debug data for an overlay */
    snapshot() {
        return {
            touches: [...this.touches.values()].map(t => ({ id: t.id, p: t.p, owner: t.owner })),
            tracks: [...this.tracks.values()].map(tr => ({
                id: tr.id, legs: [...tr.legs], legCount: tr.legCount ?? 0, distance: tr.distance,
                tolerance: tr.template.tolerance, pose: tr.smoothed ?? tr.pose,
                predicted: tr.pose ? [0, 1, 2].map(i => vertexPosition(tr.template, i, tr.pose)) : null,
                lost: tr.lostAt !== null
            })),
            pending: this.pendingSince.size
        };
    }
}

/**
 * Records a pattern from repeated samples of three touches (mini standing still on the screen).
 * Samples are aligned to the first one (cyclic order + rotation) before averaging.
 */
export class PatternRecorder {
    constructor({ samples = 60 } = {}) {
        this.target = samples;
        this.ref = null;
        this.acc = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
        this.sideSamples = [];
        this.n = 0;
    }
    get progress() { return Math.min(1, this.n / this.target); }
    get done() { return this.n >= this.target; }

    add(points) {
        const tri = describeTriangle(points);
        if (!this.ref) {
            this.ref = tri;
        }
        const { shift } = featureDistance(tri.sides, this.ref.sides);
        const refT = { vertices: this.ref.centered };
        const angle = solveRotation(refT.vertices, tri.centered, shift);
        for (let i = 0; i < 3; i++) {
            const v = rotate(tri.centered[(i + shift) % 3], -angle);
            this.acc[i].x += v.x; this.acc[i].y += v.y;
        }
        this.sideSamples.push([0, 1, 2].map(k => tri.sides[(k + shift) % 3]));
        this.n++;
        return this.progress;
    }

    jitter() {
        if (this.sideSamples.length < 2) return 0;
        let total = 0;
        for (let k = 0; k < 3; k++) {
            const v = this.sideSamples.map(s => s[k]);
            const m = v.reduce((a, b) => a + b, 0) / v.length;
            total += v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length;
        }
        return Math.sqrt(total / 3);
    }

    result(extra = {}) {
        if (!this.n) return null;
        const verts = this.acc.map(v => ({ x: v.x / this.n, y: v.y / this.n }));
        const jitter = this.jitter();
        const suggested = Math.round(Math.min(8, Math.max(2, 3 * Math.sqrt(3) * jitter)) * 10) / 10;
        return makeTemplate(verts, { tolerance: suggested, ...extra, jitter });
    }
}
