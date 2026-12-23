# Apex HUD

Your own head-up display for iDrive 7 / 8, with a screen per drive mode. US units by default (°F, psi, miles, MPG,
lb-ft, hp, 12-hour clock); **Units** switches them all to Metric or UK at once, and **Units, one by one** changes
each on its own.

| Sport | Comfort | Eco Pro |
|---|---|---|
| ![Sport](../../docs/screens/apexhud-hud-sport.png) | ![Comfort](../../docs/screens/apexhud-hud-comfort.png) | ![Eco Pro](../../docs/screens/apexhud-hud-eco.png) |
| ![Hot engine](../../docs/screens/apexhud-hud-sport-hot.png) | ![Cold engine](../../docs/screens/apexhud-hud-comfort-cold.png) | ![Calibration grid](../../docs/screens/apexhud-hud-grid.png) |

*Renders with simulated data. The speed, the speed-limit sign and the turn arrow are stand-ins for what BMW
and Waze draw in the bottom row. Exactly where they appear on your car isn't known yet.*

## What it shows

- **Sport:** a rev bar with a shift light that flashes at the shift point, the gear, and four values you pick.
  By default these are oil temperature, boost, coolant temperature and sideways g.
- **Comfort:** three lines in the top right: the time, range and outside temperature by default.
- **Eco Pro:** one large value and two small ones: range, fuel use now and trip average by default.
- **Every screen:** a red banner when the oil or coolant is too hot, and an amber note while the oil is
  cold, with the rev limit to keep under.

### Picking values

Every slot can show any of **186 values**:
- **Apex HUD's own 13:** oil, coolant, boost, sideways g, forward g, torque, power, rpm, fuel use now, trip average,
  range, outside temperature, time.
- **Every value Live Data knows** (the Live Data app in this repo's history, by cauliflowermossgrape and contributors):
  - 49 car signals: tyre pressures and temperatures, pedal, steering angle, yaw, fuel in the tank, the board
    computer's averages and more.
  - 123 engine-unit values: oil pressure and level, rail pressure, lambda, knock and ignition per cylinder, VANOS,
    battery, spark plugs and more.

Two ways to pick:
- **Tap a value on the head unit's HUD tab:** a list opens by group (Apex HUD, Car: ..., Engine: ...), with what
  each value reads now. All 186 values are there.
- **Settings › Sport / Comfort / Eco Pro:** lists Apex HUD's 13 and 30 common ones (oil pressure, oil in the sump,
  intake air, charge air, rail pressure, lambda, knock retard, tyre pressures and more). The iDrive 7 settings
  screen only has room for about 40 per slot. The app's own settings sheet (full-screen layout) lists every value
  after those.

Values follow your units: pressures in psi, bar or kPa, volumes in gallons or litres, speeds in mph or km/h, and
so on. A value your car doesn't have shows "n/a". A value it hasn't sent yet shows "--".

For each drive mode, **Show in ...** picks any of the three screens, or nothing.

## Waze and BMW's own display

- **Bottom row:** the app never draws in the HUD's bottom row (y 308 and below on the 800 × 480 HUD). BMW's
  speed, the speed-limit sign and the navigation turn arrow (BMW's own, or Waze through Android Auto / CarPlay)
  have it to themselves. `node kit/tools/test_apexhud.js` checks every screen with every value, in every unit,
  pixel by pixel.
- **Instrument cluster:** the app draws nothing there, so Waze's map on the cluster is left alone.
- **`exclusive`:** the HUD layer never sets it, because it would hide the Android Auto / CarPlay picture under it.
- **Pop-ups:** BMW's media and list pop-ups take the HUD, and the cluster-render service gives it back after.

## The head unit's page

![The HUD tab](../../docs/screens/apexhud-1-page.png)
![The Values tab](../../docs/screens/apexhud-2-values.png)

- **HUD tab:** shows the same frame as the windshield, plus the status of the drive mode, the HUD link and
  the diagnostics.
- **Values tab:** shows every value in the units you chose.
- **Preview mode:** steps through Sport, Comfort and Eco Pro while parked, on the head unit's screen and on
  the HUD. It goes back to following the drive mode when you drive off.

## What it needs

- **The cluster-render service** on the head unit. It is installed separately and this kit doesn't include
  it. Waze on the cluster runs on it, so if Waze shows there, it is already installed. Without it, the app
  runs, shows the HUD on the head unit's screen only, and its HUD line reads "cluster-render is not
  installed or not running".
- **Its client, `cluster_render_client.js`**, comes with the app (MPL-2.0, Robert Nisipeanu, from
  [robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps), `native/cluster-render`).

## Where the values come from

Everything here only reads from the car. The app never writes to it.

- **Car signals:**
  - rpm, speed, gear, g, oil and coolant temperature, torque (kit `car.js`)
  - drive mode and boost (FES), range (KombiIF), outside temperature (EnvironmentalInformation)
  - every other signal Live Data decodes (`ld_signals.js`)
- **The engine unit**, through the kit's read-only link:
  - **Fuel rate:** its own value `5656`, else OBD `5E`, else air flow. Read about once a second while the engine
    runs.
  - **Any engine value a slot shows:** read one request at a time, and only while it's on the HUD (`values.js`).
    The identifiers and their decoding come from Live Data (`ld_useful.js`, `ld_std.js`, `catalog/DME8FF_R.json`)
    and belong to the **B58 / B48 / B38** engine unit. Other engines get the OBD-II alternatives where there are
    any, otherwise "n/a".
  - A value the unit refuses is asked again after 30 s.
  - You can turn engine reads off in **Engine and warnings**.

`ld_signals.js`, `ld_useful.js` and `ld_std.js` are Live Data's files, copied unchanged. To update the Settings
lists after changing them, run `node kit/tools/apexhud_options.js`.

## Not tried on a car yet

- **The HUD area (552 × 280 at 124, 100):** this was measured on another car. Use **Head-up display ›
  Calibration grid** and **HUD position** to fit it to yours.
- **Drive-mode values, the boost field, and range:** the range unit is assumed to be km. The drive-mode values
  and the boost field come from another app's notes.
- **Engine values:** which ones your engine unit answers. Live Data's own notes say its battery and converter
  layouts were never checked on a car. Its oil pressure (4436 − 4201) is decoded exactly as Live Data does it.
- **Picker and Settings:** the tap-to-pick list needs the GPU renderer (the default). On the iDrive 7 settings
  screen, a value picked outside the common 43 may show no row selected.
- **Waze on the cluster at the same time:** whether the HUD layer stays up then.
