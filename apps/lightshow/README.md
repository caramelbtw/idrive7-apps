# LightShow

BMW exterior light show, running on the MGU head unit (iDrive 7 / iDrive 8). For use on private property only.

**Tested and working on a G01 X3. It should work on other G-series cars with iDrive 7 or 8.** Lamps a car doesn't
have (rear fogs, front fogs, corner lights) stay dark in the patterns. On Setup, **Light functions: Ready (D542)**
shows that the light shows will run on that car.

<p align="center">
  <img src="../../docs/screens/lightshow-strobe.gif" alt="LightShow playing Whiteout, switching to 1.5x, pausing for the brake pedal, then playing Chaos" width="100%"><br>
  <sub>Whiteout (fogs, brake, both corners) at 1x and 1.5x, the brake pedal pausing it (BRAKE badge), then a live switch to Chaos, which uses every lamp. Lamps shows only the selected pattern's lamps. Recorded from the app with a simulated car (about 200 ms per light command, as on the real link).</sub>
</p>

**[Open the interactive preview](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-preview.html)**:
every page in your browser, with a simulated car, a brake pedal button and a simulated phone that sends patterns
to it. The link works for anyone, so it's the one to share. The file is
[docs/lightshow-preview.html](../../docs/lightshow-preview.html); it also opens straight from a clone.

**[Read the guide](../../docs/lightshow-guide.md)**: installing, first start, playing, making your own patterns on
your phone, pattern codes and troubleshooting, step by step.

<table>
<tr>
<td width="50%"><img src="../../docs/screens/lightshow-2-braking.png" alt="Strobe page while braking"><br><b>Strobe</b>: patterns, speed, flash timing and the lamps the selected pattern uses; here Whiteout, paused by the brake pedal</td>
<td width="50%"><img src="../../docs/screens/lightshow-3-manual.png" alt="Manual page"><br><b>Manual</b>: single BDC outputs, with Restore All</td>
</tr>
<tr>
<td width="50%"><img src="../../docs/screens/lightshow-4-custom.png" alt="Custom page"><br><b>Custom</b>: phone access (QR code) and your patterns</td>
<td width="50%"><img src="../../docs/screens/lightshow-5-setup.png" alt="Setup page"><br><b>Setup</b>: connection, guards, Max run, brake pedal, theme and output names</td>
</tr>
</table>

<table>
<tr>
<td width="34%"><img src="../../docs/screens/lightshow-6-phone.png" alt="The phone page: pattern slots and the step grid"></td>
<td><b>Your phone</b>, after scanning the QR code on Custom: pick one of the eight slots (MINE marks the ones
already replaced on the car), tap lamps into steps, set the timing, watch it on a drawing of the car, then
<b>Send to car</b>. Every pattern is also a short code to keep or share. Captured from the app's own page at
phone size.</td>
</tr>
</table>

## Pages

| Page | What it does |
|------|-------------|
| **Strobe** | Pick a pattern and speed, then Play. **Lamps** at the bottom shows just the lamps the selected pattern uses (one set by a code included, with its outputs), and lights each as its flash is acknowledged. Preview runs the pattern on screen only. |
| **Manual** | Switch single BDC outputs on and off; Restore All hands them back to the car. |
| **Custom** | Phone access: a QR code that opens the pattern page on your phone. Lists your patterns, each with Remove. |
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

Any of the eight slots can play a pattern of your own, made on your phone (the [guide](../../docs/lightshow-guide.md#make-your-own-patterns-on-your-phone) goes through it step by step):

1. On **Custom**, tap **Turn on** under Phone access. A QR code appears. This needs the
   [LightShow relay](../../relay/lightshow/README.md) set up once, and the car on the internet through
   mgu-uplink (MGU Store) on your phone's hotspot.
2. Scan the code with your phone. The page opens on the phone's own mobile data.
3. The page that opens is the pattern editor: pick a slot, tap lamps into steps (up to 3 lit together, or
   none for a dark step, up to 16 steps), set the step and flash times and play it on a simulated car.
4. **Send to car.** It shows on the Strobe page with a MINE tag and on Custom under Your patterns, and stays
   there (across restarts and updates) until you tap **Remove** or **Built-in back on car** on the phone.

Every pattern is also a **code** of capital letters and digits, 7 to 42 characters (the built-in ones are
8 to 19), for example `CC896MH550`. It holds the slot, the timing and every step. The editor shows it under
Code; **Have a code?** opens one, so you can keep codes or share them. Codes leave out I, L, O and U, and end
in two check characters: a mistyped or swapped character is refused instead of flashing the wrong lamps.

### Body controller outputs in patterns

Besides the car's light functions, a pattern can flash any of the body controller's **outputs**: the same
numbered outputs as the Manual page (`0B` = output 11, and so on). On the phone page pick one under
**Output** and tap **+ Output column**: it gets a blue column, named the way you named it on the Manual page
(Setup > output names), or "Output 0B" until you do. Which lamp is on which output depends on the car's
coding, so name them from what you see on the Manual page.

An output doesn't switch itself off like a light function does. Each flash is: output on, wait the flash
time, hand it back (`2F <did> 03 <output> 01`, then `2F <did> 00 <output> 00`), so a step with an output
takes at least its flash time plus two commands (about 400 ms more). Stop, the brake pedal, Max run and any
error hand back every output at once; if the app itself dies, the body controller hands them back when the
diagnostic session times out (a few seconds). The car refuses a code that uses an output it doesn't have.

Codes with outputs are longer (8 to 80 characters). Codes without outputs are the same as before.

**ENTER CODE** under the QR code on Custom types a code in on the car itself, with no phone connection: make
the code on the pattern page below, then tap it in on the head unit's keyboard and **APPLY**. It checks the
code as you type and puts the pattern in its slot, the same as Send to car.

Without the car the same page works in any browser and only makes codes:
**[open the pattern page](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-patterns.html)**
([docs/lightshow-patterns.html](../../docs/lightshow-patterns.html), written by `node apps/lightshow/phone_page.js`).

Phone access goes through the [LightShow relay](../../relay/lightshow/README.md), a small Cloudflare Worker,
the way [idv7lol](https://github.com/ALMSTRA/idv7lol)'s online store works. The head unit's firewall lets
nothing connect in to an app, so the car never serves the phone itself:

- The QR code opens `https://<your relay>/#<box>`, where `<box>` is 26 random characters, new each time.
- While phone access is on the car posts to that box over mgu-store's internet (mgu-uplink, `app.json`
  `"internet": true`) and takes what the phone sent: every 3 seconds while the phone page is open, every 15
  while it isn't. It is off until you turn it on, and turns itself off after 15 minutes without anything
  from the phone.
- The phone can only read the slots, put a pattern code in a slot or put the built-in back. It can't switch any
  lamp or start the strobe, and the car checks every code exactly as **ENTER CODE** does, against the same
  limits as its own patterns (flash at most 500 ms, step 100 to 250 ms, up to 3 lamps together).
- Anyone who has the QR code can change your patterns while phone access is on. Turn it off when you're done.
- The relay's address stays out of the repository, in `relay_host.local.js` (git-ignored, and checked by
  `kit/tools/check_secrets.py`).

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
Patterns use the same commands for their output lamps (see [Body controller outputs in patterns](#body-controller-outputs-in-patterns)).

## Control units

| Address | Unit | Used for |
|---------|------|----------|
| 0x40 | BDC (body) | Light functions (strobe), digital outputs (manual) |

## Files

| File | What it is |
|------|-----------|
| `main.js` | The app: pages, drawing, input |
| `strobe.js` | Patterns, timing, strobe engine, manual outputs |
| `code.js` | Pattern codes: a pattern as capital letters and digits, with check characters |
| `phone.js` | Phone access through the relay (its host from `relay_host.local.js`, never committed) |
| `net.js` | HTTPS over mgu-store's uplink: the lease, DNS at its servers, certificate check |
| `phone_page.js` | The page the phone opens (written out as relay/lightshow/page.html and docs/lightshow-patterns.html) |
| `qr.js` | QR codes for the Custom page |
| `link.js` | Diagnostic link with an allowlist of services and DIDs |
| `app.json` | App manifest |
