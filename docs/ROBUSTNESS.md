# Mini recognition: paper comparison and large-screen robustness

This note compares the module with *PTPG: A Poisson Triangular Pattern Generator for Tokens on
Tangible Surfaces* (Huang et al., IEEE Access 2020) and lists what makes recognition robust on large
touch tables.

## 1. Paper vs. the previous implementation

| Paper step | What v1.0 did | Effect | Now |
|---|---|---|---|
| Sort the 3 vertices counter-clockwise (Fig. 1a) | `atan2(point[1] - center[1], …)` on `{x,y}` objects is `NaN`, so the sort did nothing | The feature vector depended on **which leg touched first**. Half of all landing orders give the mirrored feature (distance √2·Δside instead of 0) and a wrong rotation. A 50 px threshold hid this, but made patterns easy to confuse | Exact orientation test (cross product) |
| Template distance = min over the 3 cyclic shifts (eq. 1) | Implemented, but the returned shift index was mirrored (d0→2, d2→0) and ties returned "no match" | Wrong reference vertex for rotation | `featureDistance` returns distance and shift |
| Rotation from the first matched vertex (Fig. 1d) | Angle between centre vector and a side vector (`sideVectors[2]` also pointed the wrong way) | Rotation jumped | Least-squares rotation over all 3 legs |
| Thresholds relative to the sensing error | Fixed pixels on `screenX/Y` | Depends on screen size, DPI, browser zoom and window position. `screenX` is not `clientX` unless the browser is full screen (this is why X/Y scale was needed) | Everything in millimetres from `clientX/Y`, px/mm calibrated per display |
| Generate patterns with Poisson disk sampling + constraints (a)–(c), (e) | Not implemented | Patterns were chosen by hand with no distance check | Generator tab (Algorithm 1) and a quality check for every pattern |

Other problems I found and fixed:

- Recognition looked at all touches, including legs of other minis and fingers, and took the first match below the threshold, not the best one. There was no check for ambiguous matches.
- While the game was paused, `touchend` was ignored completely, so touches stayed in the list forever ("phantom legs"). The browser's `event.touches` list was never used to clean up.
- If a mini kept 2 legs, the update was commented out. With 1 leg the token was dropped at once. A lost leg was never picked up again.
- Recording averaged the first three touches in array order without aligning them and gave no feedback.
- Settings sent by a non-GM went to `module.tui_vtt` (underscore) and never arrived.
- The two-finger midpoint was `a + b / 2` instead of `(a + b) / 2`.
- The release workflow zipped `MaterialPlane.js`, and the manifest only declared v10.

## 2. What the tracker does now

`src/Pattern/tracker.js` (framework free, unit tested) adds what the paper leaves to the application:

1. **Only free touches are matched.** Touches already used by a mini are excluded, so 6 minis on the table do not create hundreds of false triangles.
2. **Best-first global assignment.** All triangles that match are scored by distance ÷ tolerance and assigned greedily, one track per pattern ID.
3. **Ambiguity rejection.** The best template must beat the second best by half a tolerance.
4. **Confirmation delay** (default 80 ms). The triangle must stay rigid before it counts as a mini, which rejects most three-finger gestures (the paper names these as its main false positive).
5. **Marker loss.** With 2 legs the pose comes from a rigid transform of the known edge; with 1 leg the last rotation is kept. A new touch where a missing leg is predicted is attached to it again.
6. **Grace period** (default 400 ms) before a mini that lost all legs (or kept only one) is dropped. This covers flicker on large frames and lifting slightly.
7. **Rigidity check.** A leg that no longer fits the shape (e.g. a finger merged in) is detached.
8. **Ghost suppression.** A new touch within 2.5 mm of an existing leg is ignored, and a lifted mini's last leg can no longer act as a door tap.
9. **One Euro smoothing** of position and rotation: steady when the mini rests, responsive when it moves.

The simulation test moves 6 minis with 0.6 mm noise, 2 % leg drop-outs per frame, random ghost
touches and three-finger taps. All minis are recognised, with no false minis and no dropped tokens.

## 3. Recommendations for large touch screens

### Know your sensor
- **IR frames** (most TV overlays): legs must block the beams, so make them opaque, about 6–8 mm wide and tall enough to reach the beam height. Two legs on the same horizontal or vertical line hide each other, and two touches can create "ghost" points at the other corners of their rectangle. So avoid flat triangles (smallest angle ≥ 20°) and near-right triangles. The generator and quality check do both.
- **PCAP (capacitive)**: connect all three legs to each other, as in the paper's copper layer, and ideally to a bigger conductive body or top plate. Untouched passive tokens often fade after a few seconds because the controller re-baselines. The grace period hides short drop-outs, but more coupling area is the real fix. Turn off palm rejection and use the "thick glass/glove" firmware mode if the panel has one. Constraint (e) (avoid right angles) prevents the paper's marker-loss case.

### Touch point limit
- The Screen tab shows `navigator.maxTouchPoints` and how many minis fit (3 legs each). A 10-point frame carries only 3 minis, plus no fingers. For a full party, use a 20–40 point frame.
- Run the frame in **HID multi-touch** mode, not mouse emulation.
- In Windows, turn off three- and four-finger touch gestures (Settings › Bluetooth & devices › Touch). Otherwise Windows takes over three-leg contacts and sends `touchcancel`.

### Scale and DPI
- Run the table browser in full screen (F11 or kiosk) at 100 % browser zoom.
- Calibrate px/mm once per display in the Screen tab (100 mm ruler). Patterns are stored in mm, so the same minis work on another table and at any canvas zoom.
- X/Y scale is now only fine alignment around the screen centre. It should normally stay at 1.

### Pattern design
- Measure your error first. Record a mini: the overlay shows the side-length jitter, and the suggested tolerance is about 3σ·√3. Set the generator's pattern distance r to at least 2.5–3× the tolerance.
- Most controllers merge touches closer than ~10–15 mm, so keep the minimum side ≥ 12 mm.
- 25 mm (1") bases have room for very few patterns. Put minis on 40–50 mm carrier discs. Typical generator output with the default constraints (min side 12 mm, r 6 mm):

  | max side | plain | optimised (no right angles) |
  |---|---|---|
  | 30 mm | ~9 | ~1 |
  | 40 mm | ~24 | ~3 |
  | 50 mm | ~47 | ~16 |
  | 60 mm | ~79 | ~35 |

  The optimisation matters on capacitive panels. On an IR frame you can turn it off and keep the 20° minimum angle.
- Print the SVG sheet at 100 % to place the legs. The red leg is "front" (rotation 0). Use the per-pattern rotation offset if a token faces the wrong way.

### Next steps worth trying
- **Contact size as an extra feature** (paper's future work): many PCAP drivers report `Touch.radiusX/radiusY`. Legs have a constant contact size and fingers do not, which would remove the remaining finger false positives.
- **A fourth leg** for redundancy: any 3 of 4 identify the mini, so one lost leg never matters. It costs one touch point per mini.
- Keep the debug overlay on during a test session. It shows match distance against tolerance per mini, which tells you exactly which tolerance to adjust.
