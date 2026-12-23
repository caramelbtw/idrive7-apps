<h1 align="center">iDrive apps</h1>

<p align="center">
  <b>Apps for the BMW MGU head unit (iDrive 7 / iDrive 8).</b>
</p>

<p align="center">
  <a href="#readiness">Readiness</a> · <a href="#lightshow">LightShow</a> · <a href="#blackout">Blackout</a> · <a href="#service-history">Service History</a> · <a href="#apex-hud">Apex HUD</a> · <a href="#probe">Probe</a>
</p>

## Readiness

<p align="center">
  <img src="docs/screens/readiness-1-readiness.png" alt="Readiness page: verdict, progress bar, monitors and the driving style to use now" width="100%">
</p>

A read-only emissions readiness and fault app: a progress bar of the readiness monitors, BMW's own fault codes,
and the driving that completes the rest. It never clears faults, codes, resets or actuates anything: every request
goes through a guard that only lets a fixed list of reads reach the car.

<table>
<tr>
<td width="50%"><img src="docs/screens/readiness-2-faults.png" alt="Faults page"><br><b>Faults</b>: the engine and gearbox fault memory as BMW hex codes with BMW's text, the readiness system each belongs to, and its state</td>
<td width="50%"><img src="docs/screens/readiness-3-plan.png" alt="Drive plan page"><br><b>Drive plan</b>: the steps that complete the incomplete monitors, in order</td>
</tr>
</table>

**[More about Readiness](apps/readiness/README.md)**

## LightShow

<p align="center">
  <img src="docs/screens/lightshow-strobe.gif" alt="LightShow playing Whiteout, switching speed, pausing for the brake pedal, then playing Chaos" width="100%">
</p>

An exterior light show: eight patterns flashed with the body controller's own lamp functions, a
brake pedal override that always wins, and your own patterns made on your phone: scan a QR code on the car, build
the pattern, send it. For private property only.

**Tested and working on a G01 X3. It should work on other G-series cars with iDrive 7 or 8.**

<table>
<tr>
<td width="50%"><img src="docs/screens/lightshow-4-custom.png" alt="Custom page with the QR code"><br><b>Custom</b>: phone access and your own patterns</td>
<td width="50%"><img src="docs/screens/lightshow-3-manual.png" alt="Manual page"><br><b>Manual</b>: single body controller outputs, with Restore All</td>
</tr>
</table>

**[Try it in your browser](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-preview.html)**
(every page, a simulated car and a simulated phone) · [guide](docs/lightshow-guide.md) ·
[more about LightShow](apps/lightshow/README.md)

## Blackout

> **Work in progress** — BDC output control is being tested on-car. The app installs and runs, but the
> blackout sequence may not yet switch all lights on every BDC variant.

<p align="center">
  <img src="docs/screens/blackout-1-idle.png" alt="Blackout idle: a single BLACKOUT button in the center of the screen" width="100%">
</p>

One tap kills every light on the car. It forces all body controller outputs off (exterior and interior), dims
the dashboard backlight through the instrument cluster, and closes the sunroof. When you restore, the lights
and dashboard go back to normal — the sunroof stays closed. No time limit: it stays blacked out until you
hit Restore or Stop. For private property only.

<table>
<tr>
<td width="50%"><img src="docs/screens/blackout-2-active.png" alt="Blackout active: 32 lights off, dashboard and sunroof closed, with a RESTORE button"><br><b>Active</b>: 32 outputs blacked out + dashboard off + sunroof closed</td>
<td width="50%"><img src="docs/screens/blackout-4-setup.png" alt="Setup page: connection status, diagnostics stats, state"><br><b>Setup</b>: BDC, FZD and KOMBI connection, diagnostics stats, current state</td>
</tr>
</table>

<sub>Pictured with a simulated car.</sub>

**[The app's code](apps/blackout/)**

## Service History

<p align="center">
  <img src="docs/screens/servicehistory-1-entry.png" alt="Service History page: today's date and the car's mileage, the services done as tiles, Add to service history" width="100%">
</p>

Adds a service you did to the car's own **Service history** list in iDrive. The date and the mileage come from the
car (the head unit's clock and the instrument cluster's odometer) and can't be changed: you pick the services you
did, press **Add to service history**, then press again to confirm. The entry is written as an independent
workshop, under the name you set. It talks only to the head unit, through a guard that checks each record byte by
byte and refuses every other unit and service.

**Not yet tested on a car.**

<table>
<tr>
<td width="50%"><img src="docs/screens/servicehistory-2-confirm.png" alt="The Add button asking for the confirming press"><br><b>Confirm</b>: the second press, within 5 seconds, adds the entry</td>
<td width="50%"><img src="docs/screens/servicehistory-3-settings.png" alt="Settings page"><br><b>Settings</b> (the gear, top right): who did the work (a shop name, DIY or a dealer code, up to 7 characters), km or miles, the colour theme</td>
</tr>
</table>

<sub>Pictured with a simulated car.</sub>

**[The app's code](apps/servicehistory/)**

## Apex HUD

<p align="center">
  <img src="docs/screens/apexhud-hud.gif" alt="Apex HUD on the head-up display: a pull through 3rd gear with the rev bar going yellow and red and flashing at the shift point, 4th gear, then the Comfort and Eco Pro pages" width="100%">
</p>

Your own page on the head-up display, set for each drive mode:
- **Sport:** a rev bar that ends yellow and red and flashes at your shift point, the gear, and four values.
- **Comfort:** the time, range and outside temperature.
- **Eco Pro:** range and fuel use.

Every value can be changed for another: there are 186 to pick from, Apex HUD's own and every car signal and
engine value of Live Data, oil pressure included. Tap a value on the head unit to pick its replacement. US units by
default; metric and UK with one setting, or each unit on its own.

It stays above BMW's speed and the navigation arrow and leaves the cluster alone, so Waze on the cluster keeps
working. It also warns of a hot or cold engine. It only reads from the car.

**Not yet tried on a car.** It draws on the HUD through the cluster-render service, which Waze on the cluster
also uses. The service's client from [robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps)
(MPL-2.0) comes with the app.

<table>
<tr>
<td width="50%"><img src="docs/screens/apexhud-1-page.png" alt="The head unit page: the HUD as it shows now, and its status"><br><b>On the head unit</b>: the HUD as it shows now, with oil pressure and knock retard picked; tap a value to change it</td>
<td width="50%"><img src="docs/screens/apexhud-3-picker.png" alt="Picking a value: the Engine: Oil group, Oil pressure chosen"><br><b>Pick a value</b>: by group (Car, Engine: Oil, Engine: Fuel ...), with what each reads now</td>
</tr>
<tr>
<td width="50%"><img src="docs/screens/apexhud-hud-sport-hot.png" alt="A hot engine: a flashing banner over the top"><br><b>Hot engine</b>: oil or coolant over your limit, a flashing banner</td>
<td width="50%"><img src="docs/screens/apexhud-hud-grid.png" alt="The calibration grid"><br><b>Calibration grid</b>: to move the page until all four edges show</td>
</tr>
</table>

<sub>Pictured with a simulated car. On the HUD pictures, the speed, limit sign and turn arrow at the bottom are
stand-ins for what BMW and Waze draw there.</sub>

**[More about Apex HUD](apps/apexhud/README.md)**

## Probe

<p align="center">
  <img src="docs/screens/probe-1-scan.png" alt="Probe Scan page: the control units found on the bus" width="100%">
</p>

A diagnostic explorer for working out how the car's controls work: it scans the bus for control units, reads their
identification, finds the services and data identifiers (DIDs) each one answers, reads fault memory, and logs
traffic to show which DIDs change while you use a control. Pages: Scan, Detail, DIDs, Faults and Log. (Pictured
with a simulated car.)

**[The app's code](apps/probe/)**

---

<sub>Installing, building and the repository layout: [docs/install.md](docs/install.md). A fork of
[cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps); credits and licences are
in the same file.</sub>
