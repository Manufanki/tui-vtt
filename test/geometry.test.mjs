import test from "node:test";
import assert from "node:assert/strict";
import { makeTemplate, templateFromSides, matchTriangle, featureDistance, sortCCW, sideLengths, rotate, qualityReport, migrateLegacyTemplate, isConfidentMatch, poseFromTwo } from "../src/Pattern/geometry.js";
import { generatePatterns, satisfiesShape, DEFAULT_GENERATOR, patternsToSvg } from "../src/Pattern/generator.js";

const perms = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
const place = (tpl, angle, c) => tpl.vertices.map(v => { const r = rotate(v, angle); return { x: r.x + c.x, y: r.y + c.y }; });

test("feature vector is independent of touch order (all 6 permutations)", () => {
    const pts = [{x:0,y:0},{x:30,y:0},{x:8,y:22}];
    const ref = sideLengths(sortCCW(pts).points);
    for (const p of perms) {
        const s = sideLengths(sortCCW(p.map(i => pts[i])).points);
        assert.ok(featureDistance(s, ref).distance < 1e-9, `perm ${p}`);
    }
});

test("legacy unsorted feature is wrong for mirrored touch orders (explains flaky recognition)", () => {
    const pts = templateFromSides([20,30,38]).vertices;
    const raw = q => [Math.hypot(q[1].x-q[0].x,q[1].y-q[0].y), Math.hypot(q[2].x-q[1].x,q[2].y-q[1].y), Math.hypot(q[0].x-q[2].x,q[0].y-q[2].y)];
    const ref = raw(pts);
    const fails = perms.filter(p => featureDistance(raw(p.map(i => pts[i])), ref).distance > 3).length;
    assert.equal(fails, 3); // half of all landing orders were not recognised
});

test("match recovers id, rotation and centre for any rotation/order", () => {
    const templates = [templateFromSides([20,30,38],{id:1}), templateFromSides([25,40,30],{id:2}), templateFromSides([18,26,35],{id:3})];
    for (let k = 0; k < 200; k++) {
        const t = templates[k % 3];
        const angle = (k * 0.37) % (2*Math.PI) - Math.PI;
        const c = { x: 100 + k, y: 50 + k/2 };
        const pts = place(t, angle, c);
        const p = perms[k % 6].map(i => pts[i]);
        const m = matchTriangle(p, templates);
        assert.equal(m.template.id, t.id);
        assert.ok(m.distance < 1e-6);
        const da = Math.atan2(Math.sin(m.angle-angle), Math.cos(m.angle-angle));
        assert.ok(Math.abs(da) < 1e-6, `angle ${m.angle} vs ${angle}`);
        assert.ok(Math.hypot(m.center.x-c.x, m.center.y-c.y) < 1e-6);
        assert.ok(isConfidentMatch(m));
    }
});

test("pose from two legs", () => {
    const t = templateFromSides([20,30,38]);
    const pts = place(t, 1.1, {x:10,y:20});
    const pose = poseFromTwo(t, 0, pts[0], 2, pts[2]);
    assert.ok(Math.abs(pose.angle - 1.1) < 1e-9);
    assert.ok(Math.hypot(pose.center.x-10, pose.center.y-20) < 1e-9);
});

test("quality report flags equilateral, right triangles and conflicts", () => {
    const eq = templateFromSides([30,30,30],{id:1});
    assert.ok(qualityReport(eq).some(i => i.code === "equilateral"));
    const right = templateFromSides([30,50,40],{id:2}); // 3-4-5
    assert.ok(qualityReport(right).some(i => i.code === "markerloss"));
    const a = templateFromSides([20,30,38],{id:3}), b = templateFromSides([21,30,38],{id:4});
    assert.ok(qualityReport(a,[a,b]).some(i => i.code === "conflict"));
});

test("generator honours PTPG constraints and minimum distance", () => {
    const o = { ...DEFAULT_GENERATOR, runs: 3 };
    const pats = generatePatterns(o);
    assert.ok(pats.length >= 5, `got ${pats.length}`);
    for (const p of pats) assert.ok(satisfiesShape(p.sides.map(s => s), { ...o, minSide: o.minSide - 0.1, maxSide: o.maxSide + 0.1, minSideStd: o.minSideStd - 0.1, markerDiameter: o.markerDiameter - 0.3, minAngle: o.minAngle - 0.5 }));
    for (let i = 0; i < pats.length; i++) for (let j = i+1; j < pats.length; j++)
        assert.ok(featureDistance(pats[i].sides, pats[j].sides).distance >= o.distance - 0.3);
    assert.ok(patternsToSvg(pats).startsWith("<?xml"));
});

test("legacy pixel templates migrate to mm", () => {
    const px = 4;
    const old = { id: "5", detectionThreshold: 20, sortedVertices: [{x:0,y:0},{x:120,y:0},{x:32,y:88}] };
    const t = migrateLegacyTemplate(old, px);
    assert.equal(t.id, 5);
    assert.equal(t.tolerance, 5);
    assert.ok(featureDistance(t.sides, makeTemplate([{x:0,y:0},{x:30,y:0},{x:8,y:22}]).sides).distance < 1e-9);
});
