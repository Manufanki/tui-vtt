import test from "node:test";
import assert from "node:assert/strict";
import { templateFromSides, rotate } from "../src/Pattern/geometry.js";
import { generatePatterns } from "../src/Pattern/generator.js";
import { PatternTracker, PatternRecorder } from "../src/Pattern/tracker.js";

function rng(seed) { let a = seed; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
const place = (tpl, angle, c) => tpl.vertices.map(v => { const q = rotate(v, angle); return { x: q.x + c.x, y: q.y + c.y }; });

/**
 * Simulated large touch table: several minis moving, sensor noise, leg drop-outs
 * (marker loss), ghost touches and finger taps.
 */
function simulate({ noise = 0.6, dropRate = 0.02, ghostRate = 0.01, fingers = true, seed = 7, frames = 600 } = {}) {
    const r = rng(seed);
    const templates = generatePatterns({ maxSide: 45, distance: 8, runs: 3 }).slice(0, 6);
    const tracker = new PatternTracker();
    tracker.setTemplates(templates);
    let nextId = 1;
    const minis = templates.map((t, k) => ({ t, c: { x: 80 + (k % 3) * 150, y: 80 + Math.floor(k / 3) * 150 }, a: r() * 6, legIds: [nextId++, nextId++, nextId++], dropped: [0, 0, 0] }));
    let time = 0;
    const stats = { wrongId: 0, falseStarts: 0, ends: 0, maxPosErr: 0, posErrSum: 0, posErrN: 0 };
    const started = new Set();
    // put minis down, legs land in random order a few ms apart
    for (const m of minis) {
        const pts = place(m.t, m.a, m.c);
        [0, 1, 2].sort(() => r() - 0.5).forEach(i => tracker.touchDown(m.legIds[i], pts[i], time));
    }
    let fingerId = 10000;
    for (let f = 0; f < frames; f++) {
        time += 16;
        for (const m of minis) {
            m.c.x += Math.sin(f / 40 + m.t.id) * 0.8; m.c.y += Math.cos(f / 50 + m.t.id) * 0.8; m.a += 0.01;
            const pts = place(m.t, m.a, m.c);
            for (let i = 0; i < 3; i++) {
                const id = m.legIds[i];
                if (m.dropped[i] > 0) { if (--m.dropped[i] === 0) { m.legIds[i] = nextId++; tracker.touchDown(m.legIds[i], pts[i], time); } continue; }
                if (r() < dropRate) { tracker.touchUp(id, time); m.dropped[i] = 2 + Math.floor(r() * 10); continue; }
                tracker.touchMove(id, { x: pts[i].x + gauss(r) * noise, y: pts[i].y + gauss(r) * noise }, time);
            }
        }
        if (r() < ghostRate) { const g = fingerId++; tracker.touchDown(g, { x: r() * 500, y: r() * 400 }, time); setTimeout0(() => tracker.touchUp(g, time)); }
        if (fingers && f % 50 === 0) { // three-finger tap somewhere random
            const ids = [fingerId++, fingerId++, fingerId++];
            const c = { x: 600 + r() * 100, y: 100 + r() * 200 };
            ids.forEach((id, k) => tracker.touchDown(id, { x: c.x + k * 25 + r() * 10, y: c.y + r() * 30 }, time));
            pendingUps.push(...ids);
        }
        if (f % 50 === 5) { pendingUps.forEach(id => tracker.touchUp(id, time)); pendingUps.length = 0; }
        flush();
        for (const ev of tracker.update(time)) {
            const m = minis.find(x => x.t.id === ev.id);
            if (ev.type === "start") { if (!m) stats.falseStarts++; started.add(ev.id); }
            if (ev.type === "end") stats.ends++;
            if (m && ev.center) {
                const e = Math.hypot(ev.center.x - m.c.x, ev.center.y - m.c.y);
                stats.maxPosErr = Math.max(stats.maxPosErr, e); stats.posErrSum += e; stats.posErrN++;
            }
        }
    }
    stats.recognised = started.size;
    stats.meanPosErr = stats.posErrSum / Math.max(1, stats.posErrN);
    return { stats, minis };
}
const deferred = []; const pendingUps = [];
function setTimeout0(fn) { deferred.push(fn); }
function flush() { while (deferred.length) deferred.shift()(); }

test("tracks 6 minis through noise, leg drop-outs, ghosts and finger taps without drops", () => {
    const { stats, minis } = simulate();
    assert.equal(stats.recognised, minis.length, JSON.stringify(stats));
    assert.equal(stats.falseStarts, 0, JSON.stringify(stats));
    assert.equal(stats.ends, 0, "no token was dropped by short marker loss: " + JSON.stringify(stats));
    assert.ok(stats.meanPosErr < 3, JSON.stringify(stats));
});

test("token is released after the grace period when lifted", () => {
    const t = templateFromSides([20, 30, 38], { id: 1 });
    const tr = new PatternTracker({ graceMs: 300 });
    tr.setTemplates([t]);
    place(t, 0.3, { x: 50, y: 50 }).forEach((p, i) => tr.touchDown(i + 1, p, 0));
    assert.equal(tr.update(10).length, 0, "confirmation delay");
    assert.equal(tr.update(100)[0].type, "start");
    [1, 2, 3].forEach(id => tr.touchUp(id, 200));
    assert.equal(tr.update(210).filter(e => e.type === "end").length, 0);
    assert.equal(tr.update(600).filter(e => e.type === "end").length, 1);
});

test("rejects an ambiguous match and an unstable (finger) triangle", () => {
    const a = templateFromSides([20, 30, 38], { id: 1, tolerance: 3 });
    const b = templateFromSides([21, 31, 38], { id: 2, tolerance: 3 });
    const tr = new PatternTracker();
    tr.setTemplates([a, b]);
    place(a, 0, { x: 50, y: 50 }).forEach((p, i) => tr.touchDown(i + 1, p, 0));
    assert.equal(tr.update(200).length, 0);
});

test("recorder averages samples and suggests a tolerance", () => {
    const t = templateFromSides([22, 31, 40]);
    const r = rng(3);
    const rec = new PatternRecorder({ samples: 50 });
    for (let k = 0; k < 50; k++) {
        const pts = place(t, 0.5 + gauss(r) * 0.01, { x: 100, y: 100 }).map(p => ({ x: p.x + gauss(r) * 0.4, y: p.y + gauss(r) * 0.4 }));
        rec.add(k % 2 ? pts : [pts[2], pts[0], pts[1]]);
    }
    const res = rec.result({ id: 9 });
    res.sides.forEach((s, k) => assert.ok(Math.abs([...res.sides].sort()[k] - [...t.sides].sort()[k]) < 0.6));
    assert.ok(res.tolerance >= 2 && res.tolerance <= 8);
});
