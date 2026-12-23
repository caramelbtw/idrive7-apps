# LightShow guide

How to install LightShow on your car, play the light shows, and make your own patterns on your phone. What each
page does and how it talks to the car is in the [app README](../apps/lightshow/README.md).

**[Try it in your browser first](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-preview.html)**:
the whole app with a simulated car and a simulated phone.

> **Private property only.** Flashing your car's lights on a public road is illegal in most places and confuses
> other drivers. Use LightShow parked, on private ground.

## Contents

1. [What you need](#what-you-need)
2. [Install](#install)
3. [First start: check Setup](#first-start-check-setup)
4. [Play a light show](#play-a-light-show)
5. [Make your own patterns on your phone](#make-your-own-patterns-on-your-phone)
6. [Pattern codes](#pattern-codes)
7. [Single lights (Manual)](#single-lights-manual)
8. [Troubleshooting](#troubleshooting)
9. [Removing it](#removing-it)

## What you need

- A BMW with the MGU head unit (iDrive 7 or 8) and the BDC body controller. Tested and working on a
  2020 G01 X3; it should work on other G-series cars with iDrive 7 or 8.
- Root SSH access to the head unit, and BMW's app SDK extracted from your own unit: the same as for every app in
  this repository, see the [install guide](install.md#what-you-need).
- Python 3.6+ and Node.js 14+ on your PC.
- For your own patterns from your phone: the [LightShow relay](../relay/lightshow/README.md) set up once, and
  **mgu-uplink** from the [MGU Store](https://github.com/robertnisipeanu/mgu-store) so the car has internet through
  your phone's hotspot. Without them, type codes on the car with **ENTER CODE**.

## Install

From the repository folder on your PC:

```sh
python3 kit/tools/build.py lightshow                 # -> dist/lightshow@<version>.mgu
deploy/make-car-kit.sh lightshow                     # pack it with the installer (Windows: deploy\make-car-kit.cmd lightshow)
HU=root@<unit-ip> PORT=22 KEY=~/.ssh/id_mgu deploy/push-to-car.sh check     # read-only check of the unit
HU=root@<unit-ip> PORT=22 KEY=~/.ssh/id_mgu deploy/push-to-car.sh install   # install, then restart the app platform
```

On Windows use `python` instead of `python3`, and `deploy\push-to-car.ps1` (see the
[install guide](install.md#quick-start)). Park the car with the ignition on, ideally with a battery charger
connected. After a minute or two **LightShow** appears under **Apps**.

To update later, build and install again. Your own patterns, output names and settings are kept.

## First start: check Setup

Open LightShow and tap the **gear** (top right). The Connection rows should read:

| Row | Good | If not |
|---|---|---|
| Status | Connected | "No link": the diagnostic link didn't start. Close the app and open it again. |
| Body controller | BDC (0F19C0), BDC_G11 or BDC_G05 | "Unknown": your body controller isn't one LightShow knows. |
| Light functions | Ready (D542) | "Not answered": the strobe can't run on this car. Manual may still work. |
| Brake pedal | Released - override off | "No signal": this unit doesn't offer the pedal signal, so the brake override is off. |

Press the brake pedal once: the Brake pedal row should change to **Pressed - override on**.

## Play a light show

1. On **Strobe**, tap a pattern, then a speed (2x is fastest, 0.5x slowest). **LAMPS** at the bottom shows the
   lamps that pattern uses, outputs included, and lights each one as it flashes.
2. **PREVIEW** plays it on the screen only, without the car. **PLAY** plays it on the car.
3. You can change the pattern or the speed while it plays. **STOP** ends it at once: the last lamp goes out within
   half a second.

| Pattern | Lamps |
|---|---|
| Whiteout | Front fogs x2, brake x2, both corner lamps together x2 |
| Pursuit | High beam x4, then brake, reverse, rear fog |
| Crossfire | Corner lights left / right |
| Ping-Pong | Turn signals left / right |
| Thunder | High beam, then fog lights |
| Afterburner | Brake, reverse, rear fog |
| Orbit | Every lamp around the car |
| Chaos | A random lamp every step |

**The brake pedal always wins.** While you hold the pedal, the strobe pauses and only the car's own brake lights
show (a BRAKE badge appears). It carries on when you let go.

**Max run.** Every run stops by itself after the Max run time on Setup: 30, 60 or 120 seconds with - / +.
240 and 480 seconds need the safety guards off. There is no switch for the guards: **double-tap** the
Enabled / Disabled value next to Guards on Setup. Turning them back on drops Max run to 120 seconds.

## Make your own patterns on your phone

Any of the eight patterns can be replaced by one you make. You build it on your phone and send it to the car.

**1. Turn on phone access.** Open **Custom** and tap **TURN ON**. A QR code appears.

**2. Check the car is online.** Under the QR code Custom shows **Car online** once the car reaches the relay. The
car gets internet from mgu-uplink (MGU Store) joined to your phone's hotspot. The phone uses its own mobile data,
so it doesn't need to join any car network.

**3. Scan the QR code** with the phone's camera and open the link. The page shows **Connected to the car**.

**4. Pick a slot.** The eight boxes are the eight patterns. The one you pick is the one your pattern replaces.

**5. Build the steps.** Each row is one step, played top to bottom and then again:

- Tap a lamp to light it in that step, tap again to take it out. Up to **3 lamps** can light together in one step.
- A row with no lamps is a **dark step**.
- **+ Step** copies the last step, **+ Dark step** adds an empty one, **Repeat x2** doubles the sequence, **x**
  removes a step. Up to 16 steps.
- The columns: PK park, TN turn signal, CN corner, HI high beam, FG front fogs, then the rear: BR brake, RV
  reverse, RF rear fog. Left lamps are on the left, right lamps on the right. The high beams and the front fogs
  only work as a pair: the car has no separate left and right for them.
- **Outputs:** to use one of the body controller's outputs (the numbers on the Manual page, e.g. `0B` for the
  left fog on a G01), pick it under **Output** and tap **+ Output column**. It gets a blue column with the name
  you gave it on Setup. Use outputs for single lamps the light functions don't have, such as one fog on its
  own, the tail lights or one reverse light. An output flash takes about 400 ms longer per step, because
  each output is switched on and then handed back. Tap the heading of an empty output column to remove it.

**6. Set the timing.** **Step** is how long each step lasts (100 to 250 ms) and **Flash on** how long each lamp
stays lit in it. The Speed buttons on the car still make it faster or slower. The car sends one light command
about every 200 ms, so a step with 2 or 3 lamps takes longer than one with a single lamp; **One pass on the car**
shows the real time.

**7. Watch it.** **Play** under Watch it runs your pattern on the drawing of the car, at the car's real timing.

**8. Send to car.** The phone says **Sent to car successfully** (or **Failed** and why), and the button turns
into **On the car**. Your pattern is now on the car's **Strobe** page with a
**MINE** tag, and on **Custom** under Your patterns. Pick it on Strobe and press PLAY.

**9. Turn phone access off** on Custom when you're done. It also turns itself off after 15 minutes without use.
Your patterns stay on the car either way, through restarts and app updates.

**To put a built-in pattern back:** tap **REMOVE** next to it on Custom, or on the phone pick the slot and tap
**Built-in back on car**.

The phone can only read the slots, put a pattern in a slot or put a built-in back. It can't switch lamps or start
the strobe: playing always happens on the car's screen.

## Pattern codes

Every pattern has a **code** of capital letters and digits, for example `CC896MH550`. It holds the slot, the
timing and every step. Built-in patterns come out at 8 to 19 characters; a pattern with outputs can be up to
80. Codes from before outputs existed still work and play the same lamps.

- The code shows on the phone page under **Code**; **Copy code** copies it.
- **Have a code?** opens one someone sent you. You can type it with or without spaces, in capitals or not.
- Codes never use I, L, O or U, which are easy to misread. If you type O, it is read as 0.
- The last two characters are a check: a wrong or swapped character is refused rather than playing the wrong lamps.
- Codes also work without the car. The [pattern page](https://htmlpreview.github.io/?https://github.com/caramelbtw/idrive7-apps/blob/main/docs/lightshow-patterns.html)
  works in any browser: make a pattern there, copy its code, and open it on the phone page in the car later.
- **Without phone access:** on the car's **Custom** page tap **ENTER CODE** (under the QR code), type the code on
  the head unit's keyboard and tap **APPLY**. It says whether the code is complete and right as you type.

## Single lights (Manual)

**Manual** shows the body controller's outputs. Tap one to switch it on or off; **RESTORE ALL** hands every output
back to the car. Interior outputs are hidden unless you choose **SHOW** on Setup. On Setup you can also give the
outputs names (Rename), and pick a colour theme.

## Troubleshooting

| What you see | What to do |
|---|---|
| **Phone access needs the LightShow relay set up** on Custom | This build has no relay address: see [relay/lightshow](../relay/lightshow/README.md), then build and install again. |
| **No internet** on Custom | The car isn't online. Install mgu-uplink from the MGU Store and join it to your phone's hotspot, then reinstall LightShow so it gets internet. |
| **Relay: ...** under the QR code | The car is online but can't reach the relay: check `relay_host.local.js` and that the relay is deployed. |
| **The car is offline** on the phone | Phone access is off, or the car lost internet. Turn it on again on Custom and scan the new QR code. |
| **The car has not picked it up** on the phone | The car stopped posting while you sent. Check Custom shows **Car online**, then send again. |
| **This QR code is not in use** on the phone | Each TURN ON makes a new QR code: scan the new one. |
| **Check the code: a character is wrong** | A character of a code was mistyped. Check it against the original. |
| A pattern doesn't play on the car | Check Setup: Light functions must be Ready. |
| **This car has no output ...** when sending | The pattern uses an output number this car's body controller doesn't have. |
| **Stopped: BDC refused output ...** | The body controller wouldn't switch that output. Try it on the Manual page. |
| The strobe stops by itself | Max run was reached (see Setup), or the brake pedal is held. |

## Removing it

To remove only your own patterns: **REMOVE** each one on Custom. To remove the app and everything the installer
added: `deploy/push-to-car.sh restore` (see the [install guide](install.md)).
