# TUI VTT

Foundry VTT module for touch tables: physical minis with three conductive (or IR-blocking) legs are
recognised by the triangle their legs form, tracked while they move and move the linked token.
Based on the PTPG paper (Huang et al., IEEE Access 2020).

## Setup
1. Open **Game Settings › Configure Settings › TUI VTT** (or the button in the settings sidebar) on the table display.
2. **Screen** tab: calibrate px/mm with a ruler, and check the reported touch point count.
3. **Generator** tab (optional): generate a pattern set and print the 1:1 SVG, or design printable tokens with the Blender add-on [token_generator](https://github.com/Manufanki/token_generator) and use **Import patterns (JSON)**.
4. **Patterns** tab: add a pattern and press **Record** with the mini on the screen. Fix any warnings.
5. In each token's configuration, choose the mini pattern.
6. Use **Live touch test** or the debug overlay to tune tolerance, confirmation delay and grace period.

See [docs/ROBUSTNESS.md](docs/ROBUSTNESS.md) for how recognition works and for hardware tips.

## Development
`src/Pattern/` has no Foundry dependency. Run `npm test` (Node 18+) for the geometry, generator and tracker tests.
