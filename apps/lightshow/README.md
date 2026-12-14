# LightShow

BMW exterior light show for the G01 X3, running on the MGU head unit (iDrive 7 / iDrive 8). For use on private property only.

<p align="center">
  <img src="../../docs/screens/lightshow-strobe.gif" alt="LightShow playing Whiteout, switching to 1.5x, pausing for the brake pedal, then playing Chaos" width="100%"><br>
  <sub>Whiteout (fogs, brake, both corners) at 1x and 1.5x, the brake pedal pausing it (BRAKE badge), then a live switch to Chaos. Recorded from the app with a simulated car (about 200 ms per light command, as on the real link).</sub>
</p>

**[Open the interactive preview](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-preview.html)**:
every page in your browser, with a simulated car and a brake pedal button. The file is
[docs/lightshow-preview.html](../../docs/lightshow-preview.html); it also opens straight from a clone.

<table>
<tr>
<td width="50%"><img src="../../docs/screens/lightshow-2-braking.png" alt="Strobe page while braking"><br><b>Strobe</b>: patterns, speed, flash timing and the lamp strip; here paused by the brake pedal</td>
<td width="50%"><img src="../../docs/screens/lightshow-3-manual.png" alt="Manual page"><br><b>Manual</b>: single BDC outputs, with Restore All</td>
</tr>
<tr>
<td width="50%"><img src="../../docs/screens/lightshow-4-custom.png" alt="Custom page"><br><b>Custom</b>: saved sets of outputs</td>
<td width="50%"><img src="../../docs/screens/lightshow-5-setup.png" alt="Setup page"><br><b>Setup</b>: connection, guards, Max run, brake pedal, theme and output names</td>
</tr>
</table>

## Pages

| Page | What it does |
|------|-------------|
| **Strobe** | Pick a pattern and speed, then Play. The lamp strip lights up as each flash is acknowledged. Preview runs the pattern on screen only. |
| **Manual** | Switch single BDC outputs on and off; Restore All hands them back to the car. |
| **Custom** | Save the outputs switched on in Manual as a set and switch them on again later. |
| **Setup** (gear, top right) | Connection, safety guards, theme, interior outputs on Manual, output names. |

## Patterns

| Pattern | Lamps |
|---------|-------|
| Whiteout | Front fogs x2, brake x2, both corner lamps together x2, repeat |
| Pursuit | High beam x4, then brake, reverse, rear fog |
| Crossfire | Corner lights left / right |
| Ping-Pong | Turn signals left / right |
| Thunder | High beam, then fog lights |
| Afterburner | Brake, reverse, rear fog |
| Orbit | Every lamp around the car |
| Chaos | A random lamp every step |

### Your own patterns

**[Open the pattern editor](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-patterns.html)**
([docs/lightshow-patterns.html](../../docs/lightshow-patterns.html)): pick any of the eight patterns, switch lamps
on per step in a grid (up to 3 lit together, or none for a dark step), set the step and flash times and watch it
play on a simulated car. It writes a `my-patterns.js`: save it in `apps/lightshow/` next to `main.js`, then build
and install as usual. Each pattern you changed shows on the Strobe page with a MINE tag. The app checks every entry
with the same limits as its own patterns (a flash at most 500 ms, a step 100 to 250 ms); one it can't use is
skipped, the built-in pattern stays, and the Strobe page says why. Delete the file and install again to go back.
`my-patterns.js` is in `.gitignore`, so your patterns stay out of the repo.

Speed scales both the flash length and the step. Every flash is at most 500 ms and the gap between flashes stays under 500 ms; the head unit's transport takes about 200 ms per request, so no step is faster than that.

## Brake pedal override

With any pattern and speed, pressing the brake pedal pauses the strobe: nothing more is flashed,
the last flash goes out by itself within its on time, and the car's own brake lights show. The
strobe carries on when the pedal is released. The pedal comes from the DSC's
`VehicleStabilizationManagement.StabilizationManagement.statusBrakingDriver` signal (SOME/IP, no
diagnostic traffic). While the pedal is down only TesterPresent is sent, to keep the session.
Setup shows the pedal state; "No signal" means this car's head unit doesn't offer it and the
override is off. The time held counts toward Max run.

## Max run

Every run stops by itself after the Max run time, picked on Setup (or in the HMI settings):
30, 60 or 120 s with the - / + buttons, and 240 or 480 s only with the safety guards disabled. Turning the guards back
on drops a longer setting to 120 s.

There is no switch for the safety guards: double-tap the Enabled / Disabled value next to
Guards on Setup to flip them.

## How it works

### Strobe (light functions)

Each flash is one **LEUCHTEN_FUNKTION** write to the BDC: `2E D542 00 <function> <time in 10 ms>`. The BDC lights its own lamp function and switches it off again by itself after the time, so a flash stays short however slowly requests travel. Stop cuts the last flash (`time 00 00`) and leaves the extended session (`10 01`).

### Manual (digital outputs)

- `2F <4501 | E3B5> 03 <element> 01` / `00`: output on / off (shortTermAdjustment)
- `2F <4501 | E3B5> 00 <element> 00`: hand the output back to the car (returnControlToECU)

The outputs are counted from the status read (`22 4500` / `22 E3B9`) at start: nothing is switched until you tap.

## Control units

| Address | Unit | Used for |
|---------|------|----------|
| 0x40 | BDC (body) | Light functions (strobe), digital outputs (manual) |

## Files

| File | What it is |
|------|-----------|
| `main.js` | The app: pages, drawing, input |
| `strobe.js` | Patterns, timing, strobe engine, manual outputs |
| `my-patterns.js` | Optional, yours: patterns from the pattern editor in place of built-in ones (not in git) |
| `link.js` | Diagnostic link with an allowlist of services and DIDs |
| `app.json` | App manifest |
