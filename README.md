# Toy Sync

A **UI-only** [stash](https://github.com/stashapp/stash) plugin (v0.31.0) that
drives Bluetooth toys from a scene's funscript while the scene plays in
stash's own scene player, or inside VR through
[stash-webxr](https://github.com/rezreal/stash-webxr) (see *VR playback*). No
vendor app, no server-side component: the browser talks to the devices
directly over **Web Bluetooth**.

Devices:

- **Lovense** vibrators (built in).
- More Bluetooth vibrators, each its own device kind: **We-Vibe**, **Magic
  Motion** (also FitCute, Lovelife, G Vibe), **Kiiroo / OhMiBod** vibrators,
  **Svakom**, **Lovehoney**, **Vibratissimo**, **Zalo**, and **Hismith**
  machines (the script's intensity sets the speed). They behave like a
  Lovense toy (Vibration target, Strength and Minimum level apply), on each
  model's own scale; toys with several motors drive the first. See *Other
  Bluetooth vibrators*.
- Anything **Intiface Central** connects (Satisfyer, Lelo, JoyHub, OSSM,
  Lovense extras and hundreds more): as an *Intiface vibrator* or an
  *Intiface stroker* device, through Intiface's local server. See *Intiface
  Central*.
- Bluetooth **strokers**: **Kiiroo** (Keon, Onyx+, Onyx 2, Titan, Launch),
  **The Handy** (over Bluetooth, firmware 3+), **Vorze Piston** and
  **ServeU**. Like TCode they follow the script themselves: the channel mapped
  to *Position* (by default the stroke) is sent as "go to this position in this
  time" at every script point. See *Bluetooth strokers*.
- **DG-Lab Coyote 2.0 / 3.0** e-stim: the plugin is built for them (two
  channels, calibration, nudges); their drivers live in `src/coyote/` and plug
  in through the driver registry (see *For driver authors*). Until they are
  part of the build, only Lovense is listed.

- **TCode strokers** (OSR2 / SR6 / SSR1 over Web Serial) and the **Hismith
  PiuPiu** lube launcher: the drivers from the former *TCode Player* plugin
  plug in through the same registry as self-timed devices (see *For driver
  authors*).
- The **Shockspot** thrusting machine over its USB adapter (Web Serial):
  the main script drives the depth between an entry point and a chosen
  depth, a second channel can set how soft the turns are. See *Shockspot*.
- The **DG-Lab Civet** edging sensor: an input device. It reports a pressure
  ten times per second, which the pages show and other plugins can read (see
  *Sensors*); it drives nothing, and it is what *Edging* works from.

Several devices can be connected at once, also several of the same kind (two
Coyotes, two Lovense toys, two strokers; see *Several devices of one kind*),
and all follow the scene's script; each scene can say per device which
script channel drives what (the scene page's **Interactive** tab). It never
touches stash's Handy/interactive client; both can run side by side.

## Coming from TCode Player

Toy Sync takes over what the *TCode Player* plugin did: the Interactive tab,
the navbar menu and the per-scene mapping. Scene mappings saved by TCode
Player (`tcode_map`) are read and converted automatically (see *Per-scene
mapping*); `tcode_map` itself is never changed or removed. While TCode Player
is still installed, the devices page and the Interactive tab show a notice:
uninstall it under Settings › Plugins, or the stroker is driven twice.

## Upgrading from Lovense Sync 0.1

The plugin id changed from `lovense` to `toysync`. Remove the old `lovense`
plugin folder (or uninstall it) and install Toy Sync; stash keeps settings per
plugin id, so set them again under Settings › Plugins › Toy Sync. Other
plugins using `lovense:gain`, `lovense:status` or `window.stashLovense` keep
working for this version (see *Hook contract*).

## Setup

1. **Browser:** Chrome or Edge (desktop or Android). Firefox and Safari have no
   Web Bluetooth.
2. **Secure page:** open stash over **https** or **http://localhost**. Web
   Bluetooth is disabled on plain http pages.
3. **Install the plugin:** Settings › Plugins › Available Plugins › Add
   Source with `https://rezreal.github.io/stash-toy-sync/index.yml`, then
   install Toy Sync from it. Or copy `toysync.yml`, `toysync.js` and
   `toysync.css` into a `toysync` folder in stash's `plugins` directory and
   reload plugins.
4. **Turn the device on** and make sure its vendor app (Lovense Remote /
   Connect, DG-Lab) is **not connected to it**. A device connected to a phone
   stops advertising and won't appear in the browser.
5. Open the devices page (**Devices & settings** in the **Toy Sync** menu in
   the navbar), choose your device under **Add a device** and click **Add**.
   Then click **Connect** next to it (there or in the navbar menu) and pick
   it in the browser's Bluetooth list. In an interactive scene (one with a funscript), the bar below the
   player then shows each connected device and the script channels that
   drive it.

The browser remembers the permission. Where Chrome supports
`navigator.bluetooth.getDevices()`, devices reconnect on their own the next
time an interactive scene or a Toy Sync page opens; otherwise click Connect
again. If the link drops while connected, the plugin keeps trying to
reconnect until you press **Stop** or **Disconnect**.

## Pages

The navbar menu and the bar under the player link to the pages. Each page
keeps its state in the URL, so the browser's back and forward buttons and
reloading work.

### The navbar menu

An icon in stash's navbar (next to the other utility icons) with a status
dot: grey = nothing connected, green = connected, glowing = a device is
outputting. It opens a panel with:

- the devices you added, by name (several of one kind are listed
  separately): state, **Connect / Disconnect**, and the driver's own actions
  (TCode: Home, Motion on/off); without any, a link to add one. The panel
  scrolls when they don't fit;
- **Stop all**: outputs 0 on every device and disconnects them (like Stop
  under the player);
- links to the devices page and the calibration page.

Escape or a click outside closes it; keyboard focus moves into the panel when
it opens and back to the icon when it closes.

### The scene page's Interactive tab

A tab next to stash's own scene tabs. For the open scene:

- **Script channels**: every channel of the funscript (`stroke` is the main
  axis, embedded axes by their id) with a preview line; an orange marker
  follows the video.
- **Scene offset (ms)**: shifts the script against the video for this scene
  (positive = devices run earlier; adds to *Latency compensation*).
- **Edging**: whether this scene is an edging scene: by the *Edging tag*
  (default), or on / off in this scene whatever its tags say. The line next
  to it says which applies and why.
- **Edging slowdown**: how far this scene's video slows down near the edge
  (see *Edging*): the plugin setting, no slowdown, a slowest speed from 0.75×
  to 0.1×, or pause at the edge. Saved with the mapping.
- Per device that outputs (connected or not; two Coyotes are two sections,
  by name; sensors have nothing to map and aren't listed), its
  state, live output meters, Connect / Disconnect, its preview (TCode: the 3D
  view) and one row per channel:
  - **Target**: what the channel drives on this device (the device's own
    targets, grouped; or Off). Lovense: Vibration. Coyote: Auto; for both
    channels Intensity, Balance A↔B, Pulse frequency, Pulse shape; and per
    channel (A, B) its strength, pulse frequency and pulse shape, so each
    Coyote channel can follow three script channels. TCode: its axes.
  - **Invert** and **Min / Max** (0–100): the channel's full range is lerped
    into this window, so the motion keeps its shape (Min above Max flips it).
  - **Test**: sweeps the channel's target where the driver supports it
    (TCode), otherwise the device's short test pulse.
  - **Default**: back to the device's default for that channel.
- **Pulse feel in this scene** (Coyote): per channel a fixed pulse frequency
  (Hz) and pulse shape (%) for this scene, used where no script channel
  drives them. Empty fields use the device's pulse feel (devices page).
  Saved with the mapping.
- **Save to scene** stores the mapping in the scene; **Revert** goes back to
  what is stored; **Use defaults** (then Save) removes the scene's mapping.

Changes apply live while the scene plays, before saving.

### The bar under the player

Shown for interactive scenes, and on any scene while a device is connected
(it also binds the scene: script, saved mapping and clock):

- **Toy Sync**: link to the devices page.
- Each connected device: its name, battery %, and a live output meter (one,
  or A and B for two-channel devices); a sensor shows its reading instead.
- **Connect …** buttons (one per device) while nothing is connected (the
  click is the user gesture the Bluetooth picker needs).
- **Calibrate …** when an e-stim device needs calibration first.
- **Stop**: outputs 0 on every device, disconnects them all and stops
  reconnecting.
- Device messages that say what to do, and a note when the scene has no
  funscript (the devices stay off).

### `/toysync`: devices and mapping

- Every supported device kind, with a card per device of that kind:
  its name (**Rename** in place), **Connect / Disconnect / Test / Stop**,
  status, battery, live meters per channel, the stored calibration and a
  **Calibrate** link for e-stim devices (highlighted when calibration is
  needed), the driver's own actions and settings panel (TCode: preset and
  axis limits; Coyote: its **Pulse feel**, the fixed pulse frequency and
  shape per channel with a Test button), and for self-timed devices which
  scene they are playing.
  A sensor's card shows its reading instead of meters and has no Test or
  Stop (see *Sensors*).
  Only the devices you added are shown. **Add a device** lists every driver
  in this build; **Add another …** adds one more of a kind; **Remove**
  (after a confirmation) disconnects a device and forgets it in this
  browser.
- How scripts drive the devices, and the default mapping of the open or last
  scene (which axis feeds intensity, balance, speed, channel A and B).
- A summary of the current settings (they live in Settings › Plugins ›
  Toy Sync).

### `/toysync/calibrate?device=<device id>&channel=a|b&step=1..4|review`

`device` is the device's id (`coyote-v3`, `coyote-v3:2`, see *Several
devices of one kind*); links with just the kind open the first device of
that kind.


The calibration wizard for e-stim devices, on its own page, one channel at a
time. Each step has a level control (− / + and a slider, shown as the raw
device level and % of its range) and a large **hold-to-output** button:

1. **First felt**: the lowest level you can feel. Script output starts here.
2. **Comfort max**: as strong as the strongest part of a scene should be.
   Script output never goes above it.
3. **Nudge**: a short, sharp burst above comfort max, used for nudges
   (other plugins can request them). Try it, then confirm "sharp but OK".
4. **Hard max**: the absolute ceiling, at least the nudge level. Nothing is
   ever sent above it.
5. **Review & save**.

Output runs **only while the button is held** (pointer down, or Space held),
ramping from 0 up to the chosen level over about a second instead of jumping.
Releasing, the pointer leaving the button, losing focus, switching tabs or
windows, changing step and leaving the page all stop it at once. The Stop
button stops the device outright.

Every step, channel or device change is a browser history entry, so back,
forward and reload return to the same step; invalid parameters are corrected
in place. Levels picked so far are kept for the tab (sessionStorage); saved
calibrations live in the browser's localStorage under
`toysync.calibration.<kind>.<physical id>`, per physical device (the
Bluetooth id), whichever Toy Sync device it is connected as. Channel A is
calibrated first; channel B is saved next to it. If no e-stim device is
connected, the page says so and links to `/toysync`.

## Per-scene mapping

Without a saved mapping every device uses its default (for Lovense and Coyote
exactly the behaviour described under *How the script becomes output*; TCode
maps channel names to axes from its device profile). A scene's own mapping is
stored in the scene custom field **`toysync_map`**, a JSON string you can also
edit by hand:

```json
{ "v": 1, "offsetMs": 40,
  "devices": {
    "coyote-v3": { "mapping": { "stroke": { "target": "auto" }, "e1": { "target": "a", "max": 80 } } },
    "lovense":   { "mapping": { "stroke": { "target": "intensity", "min": 10, "max": 70 } } },
    "tcode":     { "mapping": { "pitch": { "target": "R2", "invert": true, "min": 20, "max": 80 },
                                "surge": { "target": "off" } },
                   "options": { "generate": "gentle" } } },
  "edging": { "enabled": true, "slowest": 0.3 } }
```

- `devices` is keyed by device id: the kind for the first device of a kind
  (`lovense`, `coyote-v2`, `coyote-v3`, `tcode`, `piupiu`), `<kind>:2`,
  `<kind>:3`, … for further ones (`"coyote-v3:2": { … }`); `mapping` by script
  channel id (lowercase; `stroke` = the main axis). Every device has its own
  entry: a second Coyote never uses the first one's, and without an entry it
  uses its driver's default.
- An entry is `{ target, invert?, min?, max? }` (min/max 0–100, default 0 and
  100). Fields left out come from the device's default for that channel, so
  `{ "invert": true }` inverts the default target; `"target": "off"` switches
  the channel off for that device. Channels not listed keep the default.
- `options` holds per-scene options of a device (TCode: `generate`, the
  per-scene *Fill in missing axes* level; Coyote: `freqA`, `freqB` in Hz and
  `shapeA`, `shapeB` in %, its *Pulse feel in this scene*). The tab edits
  the Coyote's; others it shows read-only.
- `offsetMs` is the scene offset.
- `edging` (optional) overrides edging for this scene: `enabled` switches
  edging on or off here whatever the scene's tags say (absent = by the
  *Edging tag*); `slowest` is the
  slowest playback speed at the edge (1 = no slowdown in this scene, 0 =
  pause at the edge, else 0.1–1). Without it, the *Edging slowdown* setting
  applies.

**Migration from TCode Player.** When a scene has no `toysync_map` but a
`tcode_map`, it is converted when read (in memory): its per-channel
`{ axis, invert, min, max }` become `devices.tcode.mapping` entries
(`axis` → `target`; TCode names like `R1` become channel `r1`; entries without
`axis` keep the default axis), its `offsetMs` the scene offset and its
`generate` `devices.tcode.options.generate` (the first TCode device). TCode Player's older per-file
form (`{ "files": { "<oshash>": … } }`) uses the entry of the scene's first
file (by oshash, then md5), else the first one. Save writes `toysync_map`;
`tcode_map` is never written or removed. Use defaults + Save removes
`toysync_map`, except while the scene still has a `tcode_map`: then an empty
`toysync_map` is written, so the old mapping doesn't come back on the next
read.

## Several devices of one kind

Every device Toy Sync drives is a *device* entry of this browser. Each kind
always has its first one internally, but the menus, the scene tab and the
pages show only the devices you added (**Add a device** on `/toysync`) or
that connected once. **Add another …** adds one more of that kind (two
Coyotes, two Lovense toys, two TCode strokers, …).

- **Ids.** The first device of a kind has the kind as its id (`coyote-v3`),
  so everything saved before stays valid; further ones are `coyote-v3:2`,
  `coyote-v3:3`, … (the lowest free number). Scene mappings and calibration
  links use these ids, so they mean the same device in every browser that
  set up its devices the same way.
- **Names.** Each device has a name (default: the driver's name, then
  "… 2", "… 3"); rename it on its card. Menus, the bar and the scene tab use
  it.
- **Per browser.** Which devices exist and their names live in this
  browser's localStorage (`toysync.instances`, with an `added` flag per
  device), because the hardware belongs to the machine. A list stored before
  that flag counts its extra and renamed devices as added; the others
  appear again once they reconnect.
- **Own device, own mapping.** Each device remembers its own physical
  device and reconnects only that one: the first under the key used before
  (`lovense.device`, `toysync.coyote-v3.device`, `toysync.tcode.port`,
  `toysync.piupiu.device`, `toysync.civet.device`), the others under
  `<that key>.<device id>`.
  Only the first falls back to a granted device found by its Bluetooth name
  (or TCode Player's remembered port / launcher), and a Coyote only when that
  name is unambiguous: with two granted Coyotes and nothing remembered, the
  browser's picker lets you choose. Each device has its own
  per-scene mapping and, for TCode, its own profile (the first in the plugin
  setting `tcodeProfile`, further ones in `tcodeProfiles`, a JSON object by
  device id; a new one starts from the defaults).
- **One at a time.** Devices set their Bluetooth links up one after another:
  a second one waits ("Waiting for another device to finish connecting…"),
  because two simultaneous connects make some Bluetooth stacks hang. A
  Coyote that doesn't answer within 20 s is given up (and retried); clicking
  Connect on a device stuck connecting starts over, and so does a click when
  the Bluetooth picker has been pending for a few seconds without showing
  (a double-click doesn't open two).
- **Never twice.** A physical device is held by one Toy Sync device at a
  time: reconnecting skips devices another one holds, and picking one that
  is already connected elsewhere is refused (`Already connected as "…"`).
  Web Serial has no id that tells two identical boards apart, so two TCode
  devices remember the board type and each takes the first matching port
  that isn't open yet.
- **Remove** disconnects the device (0 first), forgets which physical
  device it was and frees it; its calibration stays stored (per physical
  device), scenes keep its saved mapping. The first device of a kind keeps
  its id and only goes back to not added, under its default name.
- Nudges, *Stop* and *Stop all* reach every device; the gain reaches the
  devices that read frames (not TCode or the PiuPiu, which an edging hold
  stops instead).

## Sensors

Input devices measure instead of outputting. They are devices like the
others (kind `civet`; connect, rename, add another, remove, reconnect on
their own), but no script drives them: they have no mapping, no Test and
nothing to stop, and frames, nudges and the gain never reach them.

**DG-Lab Civet edging sensor** (Bluetooth name `47L124000`, after DG-Lab's
[published protocol](https://github.com/dungeonlab-open/dglab-bluetooth-protocol/blob/main/civet-edging-sensor/README.md)):

- The Civet measures the air pressure in an inflatable plug, through the
  three-way connector between plug and pump bulb. Its reading is relative to
  the surrounding air: about 0 with the plug deflated, the inflation pressure
  once pumped up, and contractions show as ripples on top of that. DG-Lab's
  manual recommends inflating to less than 60 kPa: a reading above that
  gets a warning under the player and on the sensor's card. (The warning
  goes by the reading, so it is off if you zeroed while inflated.)
- **Connect** on `/toysync` or in the navbar menu, and pick
  `47L124000` in the browser's Bluetooth list. If it isn't listed, close the
  DG-LAB app and press the sensor's power button five times in a row: the
  Bluetooth icon on its display turns yellow when it can be found.
- While connected it reports its pressure every 100 ms. The card on
  `/toysync` shows the current value in kPa, the battery and a line of the
  last minute (scaled to what the pressure did in that time); the bar under
  the player shows the value next to the sensor's name.
- **Zero pressure** makes the current pressure the new 0. It is meant for a
  reading that is off 0 with the plug deflated or not attached (a shift in
  the surrounding air pressure); do it then, not while inflated. Edging
  doesn't depend on it. **Flip display** turns the sensor's own
  screen around. **Colour n of 6: next** steps the sensor's indicator to the
  next of its six colours and remembers the choice for that sensor; DG-Lab
  documents only value 1 (yellow), so the others are shown by number. All
  three are also in the navbar menu.
- If the reports stop while the link is up, the value shows as `– kPa` and
  the plugin asks the sensor to start again. A dropped link is retried until
  you press **Disconnect**, **Stop** or **Stop all** (which disconnect a
  sensor like every other device).
- **The reading changes nothing while edging is off.** Toy Sync shows it and
  passes it on: other plugins get every reading as a `toysync:sensor` event
  and the current value in `toysync:status` (see *Hook contract*). In an
  edging scene (see *Edging*) it holds the output back.

The Coyote 3.0 is called `47L121000` and uses the same Bluetooth services, so
its picker lists the Civet too. A Civet picked there is refused with a note,
and a Coyote never reconnects to a Civet by its name.

## Edging

With a pressure sensor connected, Toy Sync can hold the output back when you
get close. How close is measured by how densely your contractions come, not
by how hard: the control loop (cooldown, ramp) follows the
[Edge-o-Matic](https://github.com/MausTec/edge-o-matic-3000)'s (reimplemented
here), the measure doesn't.

**Contractions and their density.** A contraction is a quick rise of the
pressure (within 0.8 s, so breathing and drift don't count) followed by a
fall back by at least half of it; it counts once, when it
falls, so a squeeze held for a while is one. How far it has to rise follows
your own contractions: a quarter of the usual one (the median of the last
10), at least 0.5 kPa. Past that, a light one counts as much as a hard one,
so the resting pressure and how far the plug is inflated hardly matter.
Two within 0.3 s are one; a rise that hasn't come down after 15 s (drift, a
held clench) isn't one. The **density** is contractions per minute over the
last *Edging window* (default 15 s): each contraction weighs less the older
it is (about a third after one window), so a steady rhythm of one every 3 s
reads 20 per minute, and a change shows within about one window.

**When it applies.** Only in *edging scenes*, while one plays:

- a scene tagged with the **Edging tag** (default `edging`; its name or an
  alias, case ignored; empty = no scene by tag), unless
- the scene's own *Interactive* tab says otherwise: **Edging** "On in this
  scene" or "Off in this scene" wins over the tag (saved in `toysync_map`).

Outside an edging scene edging is off, whatever other plugins say. In an
edging scene it is *armed* (release denied), unless a plugin says otherwise:
while every plugin that spoke allows release (`toysync:edging` with
`allow: true`, e.g. Skilltree during a scene's release periods), it is off;
one `allow: false` is enough to arm it again.

**What it does while armed:**

- The output stays full up to half the threshold (contractions come all the
  time while you are aroused at all), then weakens to 0 at the threshold (as
  a gain, so intensity and channels, never balance or speed; it multiplies
  with the gain of other plugins).
- **At the edge** (density above *Edging threshold* while the video plays):
  the output goes to 0 and devices that time their own motion (TCode, PiuPiu)
  stop, for *Edging cooldown* plus up to 1 s at random. The cooldown starts
  over for as long as the density stays above the threshold.
- Then the output comes back from 0 over *Edging ramp*. Self-timed devices
  don't read the gain: they resume at full when the hold ends.
- **A nudge on the way there.** When the density climbs to *Edging nudge at*
  (default 80 % of the threshold), devices that have a nudge give one (the
  e-stim devices' sharp burst at the calibrated nudge level), as a warning
  before the hold: once per climb, again only after the density fell back under
  half that level, and within the usual nudge limits. 100 = only when the
  edge itself is taken, 0 = no nudge. The hold doesn't silence nudges.
- **Slowing down on the way there.** From the approach (the *Edging nudge
  at* level; at 80 % of the threshold when that is 0 or 100) the video slows
  down as the density climbs, down to *Edging slowdown* (default 0.5×) at the
  threshold. It stays there during the cooldown and comes back up to your
  speed with the output over *Edging ramp*. Every device follows the video's
  time, so strokers move slower, and speed-based output (vibration in speed
  mode, an e-stim frequency mapped to the stroke) follows the slowed stroke too. The speed changes in
  steps of 0.05, at most 1× per second. It is a factor on the speed you chose
  in the player's menu; a speed you pick in between becomes the new base.
  With 0 the approach slows to 0.25× and the video pauses at the edge; it
  plays on when the ramp starts (if you press play during that pause, it
  stays playing). A scene can choose its own value in its *Interactive* tab.
  Below about 0.5× the browser may mute the sound.
- **No sensor, no output.** While armed and the sensor gives no reading
  (not connected, out of range, battery empty), everything is held, and the
  bar under the player says so. When it returns, the output ramps up again.
- When release ends while the density is already over the threshold, the hold
  applies at once.

Edging only ever lowers the output and the playback speed.

**Orgasm detection.** Independently of all that, a held clench (5 s) or a
steady rhythm of at least 4 contractions 0.5–1.2 s apart, at a high density, is
reported as `toysync:orgasm`, with whether release was allowed.

**Finding your threshold.** The defaults (20 per minute over 15 s) are a
starting point, not measured values. `/toysync` has an *Edging* section with a
live density meter, the highest density seen so far and the contractions
counted:

1. Connect the sensor, then insert and inflate the plug as you will wear it.
   Zeroing isn't needed: only rises and falls count, not the pressure itself.
   Each contraction should count once; breathing or shifting shouldn't.
2. Measure in a scene without the edging tag (or switch edging off in its
   *Interactive* tab), so nothing is held back while you measure.
3. Press *Reset*, play a scene and stop by hand right before the point of no
   return, two or three times.
4. *Highest so far* is the density you reach at the edge; *Set threshold*
   saves 90 % of it as the threshold.
5. Play an edging scene: if it holds without reason (moving or coughing also
   squeezes the sensor), raise the threshold; if it holds too late, lower it.
   A shorter *Edging window* reacts faster but jumps more.

Reset before measuring again: going over the edge gives a much higher value.

**Recording a session.** *Recording a session* in the same section records
every reading with the density at that moment, each contraction counted
(with its rise), marks you set with *Mark: at the edge*, and what edging did
(phases, approaches, edges, orgasms), for up to an hour. *Stop and download*
saves it as `toysync-edging-<date>-<time>.json`: times in ms since the start,
pressures in kPa, the edging settings, nothing about the scene. It is meant
for tuning the detection and its defaults from real sessions.

**Batteries.** A connected device at 20 % or less is pointed out under the
player and on its card, before you press play.

## How the script becomes output

The funscript is fetched from stash (`/scene/{id}/funscript`, relative to
stash's base URL) for scenes marked interactive. Self-timed devices (TCode,
PiuPiu) read the script and the video's position themselves. For the others,
every ~50 ms the plugin turns the script into a **frame** for this instant,
one per device from that device's mapping (the default mapping gives
every device the same frame), which each device reads in its own way:

| Part | Range | From the main stroke | Used by |
| --- | --- | --- | --- |
| intensity | 0..1 overall strength | speed mode: stroke speed; position mode: depth | all devices |
| balance | 0 = channel A, 1 = channel B | depth: pos 100 (out) = A, deepest = B | e-stim |
| speed | 0..1 pulse frequency, both channels | stroke speed, only when mapped to it | e-stim |
| a / b | 0..1 per-channel strength | – (only from mapped axes) | e-stim |
| speedA / speedB | 0..1 pulse frequency of one channel | stroke speed, only when mapped to it | e-stim |
| shape, shapeA / shapeB | 0..1 pulse shape (both / one channel) | stroke intensity, only when mapped to it | e-stim |

**From the stroke** (the main axis, with the file's `range` applied):

- **speed mode** (default): intensity = |Δpos| / Δt (position units per
  second) of the segment the playhead is in, divided by *Full-power speed*
  (default 300), clamped to 0–1, smoothed with a ~150 ms filter. Still parts,
  and the time before the first or after the last action, are 0.
- **position mode**: intensity = depth / 100 with depth = 100 − pos
  (funscript position 100 is the top of the stroke = out, 0 the deepest
  point). A file marked `inverted` is taken as is (depth = pos). *Invert
  position mode* flips the intensity (not the balance).
- **balance** = depth / 100 in both modes (0.5 outside the script).
- **speed** = stroke speed / *Full-power speed*, lightly smoothed (~60 ms),
  only when the stroke is mapped to a frequency target: otherwise the pulse
  frequency is unset and the device uses its fixed pulse feel.

**Multi-axis scripts:** axes embedded in the funscript (v1.1
`axes: [{ id, actions }]` or v2 `channels: { name: … }`) can drive any part.
The *Axis mapping* setting maps axis ids to targets, e.g.
`volume=intensity, alpha=balance, e1=a, e2=b, pulse_frequency=speed`. When it
is empty, these are detected automatically (case-insensitive):

| Axis | Target |
| --- | --- |
| `volume` | intensity |
| `alpha` | balance |
| `e1`, `a`, `channel_a` | a |
| `e2`, `b`, `channel_b` | b |
| `pulse_frequency`, `frequency` | speed |

Axis positions 0–100 become 0..1. Precedence: a mapped axis beats the
stroke-derived value; direct `a` / `b` replace intensity × balance for their
channel; intensity and balance not mapped follow the stroke; a pulse
frequency not mapped stays at the device's fixed pulse feel. A script with mapped axes but
no stroke works too (intensity is then the stronger of `a` / `b`). A mapped
`a` / `b` axis outside its actions is 0 on that channel.

With the per-scene mapping, a target is fed by the channel mapped to it (after
its invert and min/max window): the main stroke gives its mode-dependent
intensity for intensity / a / b and the shape targets, its depth for
balance and its speed for the frequency targets; any other channel gives its
position / 100. The **Auto** target (the default for the stroke on e-stim
devices) feeds intensity and balance from the stroke as above, each only
while no other channel is mapped to it. It doesn't drive the pulse
frequency.

**Gain** from other plugins multiplies intensity, `a` and `b`, never balance,
pulse frequency or shape.

**Snap pulses:** if the funscript has a `snap` axis, each rising edge lifts
intensity (and `a` / `b`) to full for 300 ms (× gain), at most 3 pulses per
second.

**Latency:** the script is read *Latency compensation* ms plus the scene
offset ahead of the video (positive values make the devices run earlier, to
make up for Bluetooth lag). The latency is real time: while the video plays
slower (edging's slowdown, or your own speed setting), it covers that much
less script time, so the devices stay on the picture.

**Lovense:** level = round(20 × intensity × Strength), clamped to 0–20. With a
*Minimum level*, any intensity above 0 gives at least that level (never above
what Strength × gain allow; still 0 when the script is still). Lovense sends
only changes, at most one command every 100 ms, never overlapping writes.

**E-stim:** each channel's strength is `a` / `b` when the script maps them,
else intensity panned by balance (A = intensity × min(1, 2 × (1 − balance)),
B = intensity × min(1, 2 × balance): both at full intensity in the middle).
It becomes a device level inside the channel's calibration: 0 at or below
0.005, else first felt + strength × (comfort max − first felt), never above
hard max. An uncalibrated channel outputs nothing.

The **pulse feel** of each channel is its pulse frequency and pulse shape:
- from the script where a channel is mapped to it (the per-channel target
  wins over the both-channels one); a frequency 0..1 spans *E-stim frequency
  at slowest* to *at fastest*, a shape 0..1 is 0–100 %;
- else the scene's *Pulse feel in this scene*;
- else the device's **Pulse feel** on the devices page (stored per physical
  Coyote, next to its calibration; its Test button plays the test pulse in
  that feel);
- else 50 Hz and 100 %.

The shape is the Coyote 3.0's waveform intensity (100 % = a full, flat wave)
and the Coyote 2.0's pulse width (100 % = 60 µs); lower feels softer. The
strength always comes from the script and the calibration, and nudges keep
their own sharp waveform.

## Settings

Settings › Plugins › Toy Sync. All optional.

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | STRING | `speed` | `speed` or `position` (how the stroke becomes intensity) |
| `speedFull` | NUMBER | 300 | position units/second that count as full intensity / full speed |
| `latencyMs` | NUMBER | 0 | read the script this many ms ahead (negative = behind) |
| `invert` | BOOLEAN | off | flip position mode's intensity |
| `snapPulse` | BOOLEAN | on | pulses on the funscript's snap axis |
| `axisMap` | STRING | – | `axis=target` pairs for multi-axis scripts; empty = auto-detect |
| `nudgeCooldownSec` | NUMBER | 4 | least seconds between two nudges (at least 2) |
| `nudgesPerMinute` | NUMBER | 6 | most nudges in any rolling minute (0–10, 0 = off) |
| `estimSpeedMinHz` | NUMBER | 10 | e-stim pulse frequency at speed 0 |
| `estimSpeedMaxHz` | NUMBER | 100 | e-stim pulse frequency at speed 1 (must be above the minimum, else both defaults apply) |
| `edgingTag` | STRING | `edging` | the tag (name or alias, case ignored) that makes a scene an edging scene; empty = none (a scene can still switch edging on in its *Interactive* tab) |
| `edgingDensity` | NUMBER | 20 | contractions per minute that count as the edge (2–200) |
| `edgingWindowSec` | NUMBER | 15 | how far back the density looks, s (3–60): a contraction weighs about a third after this long |
| `edgingSlowest` | NUMBER | 0.5 | slowest playback speed at the edge (1 = no slowdown, 0 = pause at the edge, else 0.1–1); a scene's `toysync_map` can override it |
| `edgingNudgePercent` | NUMBER | 80 | the density, in % of the threshold, at which the approach gets a nudge (100 = at the edge, 0 = none) |
| `edgingCooldownSec` | NUMBER | 3 | seconds without output after an edge, plus up to 1 s at random |
| `edgingRampSec` | NUMBER | 30 | seconds back up to full after a hold (0 = at once) |
| `strength` | NUMBER | 100 | Lovense: 0–100 %, caps everything (levels, pulses, Test) |
| `minLevel` | NUMBER | 0 | Lovense: 0–20, the lowest level while the script moves |
| `namePrefix` | STRING | – | Lovense: extra Bluetooth name prefix for the picker |

Values are read leniently: missing, empty or invalid values use the default,
out-of-range numbers are clamped (frequencies to 1–1000 Hz).

## VR playback through stash-webxr

With the [WebXR](https://github.com/rezreal/stash-webxr) plugin (0.7.0 or
later) installed, scenes played **inside VR** drive the devices too, and a
Toy Sync panel shows in the headset. Without WebXR (or with a version whose
`window.stashXR` has no `onPlayback` / `hud`) none of this exists and Toy
Sync works exactly as without it.

**Connect the devices on the page first**, then enter VR: the browser's
Bluetooth picker can't open inside an immersive session. Devices paired
before reconnect on their own when a scene with a script starts in VR (where
the browser supports that, see *Setup*). On a headset browser without Web
Bluetooth, *Intiface Central* on a computer in the same network (over
`wss://`) is the way in.

**Playing a scene in VR** (WebXR's *Play in VR*, its default): WebXR plays
the scene on a `<video>` of its own, not in stash's scene player. Toy Sync
binds that scene as if it played on the scene page: it reads the scene's
details from stash (interactive, the stored `toysync_map` / `tcode_map`,
the first file, the tags for the *Edging tag*), loads its funscript and the
plugin settings, and follows that element's time, pause, seeking, buffering
and speed. Everything works as on the scene page: every device kind,
self-timed devices (TCode, strokers, PiuPiu), the latency and scene offset,
edging including the slowdown (WebXR's console shows the speed, e.g.
`Playing · 0.5×`), nudges and the hook events.

- **One scene at a time.** While WebXR reports a scene playing in VR, the
  devices follow it, even if a scene page is open behind the session; when
  you go back to the library (or VR ends) the scene page's player, if one is
  open, takes over again. Switching always stops every device first.
- **Focus mode** (another plugin, e.g. Skilltree, showing the scene page's
  own player in VR) is the scene page's player: Toy Sync follows it there as
  always and ignores what WebXR reports for it.
- **Hand-off** (WebXR 0.9 and older, *Play* set to `handoff`) leaves VR
  and plays on the scene page: the usual scene page binding. WebXR 0.10
  always plays inside VR.

**The panel in the headset** (WebXR's `hud()`; under the video in focus
mode, beside the console to the right while a library scene plays):

- each connected device with its name, battery and a live output meter (A
  and B for two-channel devices), a sensor with its reading,
- edging while armed: its phase and the density against the threshold (the
  tick on the meter),
- the messages the bar under the player shows (calibrate first, no sensor
  reading, no funscript, low battery, errors),
- a large **Stop**: like Stop under the player, output 0 on every device and
  disconnect them all (reconnect on the page).

With nothing connected in a scene with a script it shows one line instead:
connect the devices on the page before entering VR. Otherwise there is no
panel. With WebXR 0.8.0 or later it wears the console's colors (so your
stash theme's, when WebXR's *Colors* setting is `theme`); warnings stay
amber and **Stop** stays red on any palette. Older WebXR: Toy Sync's own
dark panel with a cyan rim. It updates at most five times a second and only uploads when it
changed.

**Safety** is the same as on the scene page: output only while that
element actually plays, and 0 on pause, seeking, buffering, the end, Back
to the library, the session ending, and WebXR's contract going away
(checked every second).

### The consumer side of `window.stashXR`

Toy Sync keeps its own copy of the members it uses (`src/xr/contract.ts`;
WebXR's README, *Contract for other plugins*, is the reference) and feature
detects each one: `window.stashXR`, else the `stashxr:ready` event;
`onSession`, `onPlayback` and `hud` only when they are functions.

- `onPlayback(cb)`: only `source: "library"` with a scene id and an element
  is followed (`"page"` is the scene page's own player, already bound).
  `null`, another scene or another element rebinds; answers that arrive for
  an older report are dropped.
- `onSession(cb)`: the panel exists while a session runs; `null` also ends
  any playback.
- `hud(canvas, { placement: "below", widthM: 1.4 })`: two fixed canvases
  (1200 × 480 for the panel, 1200 × 140 for the one line), registered again
  when that changes, never resized; `update()` after each repaint, `remove()`
  when the session ends. A select is hit-tested against the same widget
  list the panel was painted from (`src/xr/hudView.ts`).
- `palette()` (WebXR 0.8.0+), read once when the session starts: the
  panel's card, rim, text, meter and error colors. Missing, throwing or
  with a color that isn't `#rrggbb`: Toy Sync's own colors.
- `video.playbackRate` and `pause()` / `play()` on the library element come
  from edging's slowdown only, as on the scene page.

### Unverified on hardware

Written and tested with fakes (no headset). Not yet confirmed:

- that the in-VR player's element keeps sending its media events (pause,
  seeking, waiting) and a moving `currentTime` while the page is behind the
  immersive session, and that timers on the page run often enough there for
  ~50 ms ticks and the self-timed devices' 10–20 ms loops,
- Web Bluetooth on the Pico browser at all; if it has none, Intiface over
  `wss://` from the headset, and whether devices paired before entering VR
  stay connected through the session,
- the slowdown on the in-VR player (rates down to about 0.1×, pause at the
  edge) on a headset's video decoder,
- the panel: legibility of 30–40 px text on a 1.4 m wide quad (0.58 m beside
  the console), whether Stop is easy to hit, and stacking with Skilltree's
  panel in focus mode.

## Hook contract for other plugins (version 2)

Other UI plugins (e.g. Skilltree) can scale the output, request nudges and
follow the state, without importing this plugin. Everything goes through
`window`.

**Gain**

```js
window.dispatchEvent(new CustomEvent("toysync:gain", {
  detail: { source: "skilltree", gain: 0.5 },   // gain in 0..1
}));
window.dispatchEvent(new CustomEvent("toysync:gain", {
  detail: { source: "skilltree", gain: null },  // null removes the source
}));
```

Each `source` keeps one factor (clamped to 0..1). The effective gain is the
product of all present factors (1 when there are none) and applies
immediately. It multiplies intensity and the direct channels, not balance or
speed. Events with a missing/empty source or a non-numeric gain are ignored.
`lovense:gain` is still accepted as an alias.

**Nudge**

```js
window.dispatchEvent(new CustomEvent("toysync:nudge", {
  detail: { source: "skilltree", reason: "looked away" },
}));
window.addEventListener("toysync:nudge-result", (e) => {
  // { source, reason, accepted: true, devices: 1 }   forwarded; devices = how many nudged
  // { source, reason, accepted: false, dropped: "cooldown" | "rate" | "no-scene" | "disabled" | "invalid" }
});
```

A request asks for **one** nudge: a short, sharp burst at the calibrated nudge
level on every device that has one (vibrators don't). The plugin enforces,
however often it is asked:

- at most one nudge per *Nudge cooldown* (default 4 s, never below 2 s),
- at most *Nudges per minute* in any rolling minute (default 6, never above
  10),
- never while no scene is open in the player.

Requests over the limits are **dropped, never queued**; each one is answered
with `toysync:nudge-result` and logged to the console. Only accepted nudges
count towards the limits.

**Status**

```js
window.addEventListener("toysync:status", (e) => {
  const s = e.detail;
  // { devices: [{ instanceId: "coyote-v3" | "coyote-v3:2" | …, name: "Left",
  //               kind: "lovense" | "coyote-v2" | "coyote-v3" | "tcode" | "piupiu" | "civet"
  //                     | "wevibe" | "magicmotion" | "kiiroo" | "svakom" | "lovehoney" | "vibratissimo"
  //                     | "zalo" | "hismith" | "kiiroo-stroker" | "handy" | "vorze-piston" | "serveu"
  //                     | "intiface" | "intiface-stroker", id,
  //               status: { connection: "disconnected" | "connecting" | "connected" | "error",
  //                         device?, battery?, message?, output?: { a, b? }, needsCalibration?,
  //                         sensor?: { pressure: number | null } } }],
  //   frame: { intensity, balance, speed, a?, b?, gain? } | null,   // null = silence
  //   gain: 0..1,
  //   edging: { armed, phase: "off" | "running" | "cooldown" | "resuming" | "no-sensor",
  //             density, threshold, gain, edges, peak, contractions, rate } }
  //   density, threshold, peak: contractions per minute; contractions: counted since the peak was reset
  //   rate: the factor edging puts on the playback speed (1 = none, 0 = paused at the edge)
});
```

`devices` has one entry per device, also several of one kind;
`instanceId` is the device id (see *Several devices of one kind*), `name`
its name, `id` the physical device. Dispatched whenever a device's status
(or name), the gain, or silence/output changes;
changes of the output alone (frame values, meters, a sensor's reading) at
most 5 times per second, the latest always delivered. `sensor` is set while
an input device is connected: `pressure` in kPa, rounded to 0.1, `null`
before the first reading and when the readings stopped.

**Edging**

```js
// allow or deny release (true / false); null withdraws what this source said
window.dispatchEvent(new CustomEvent("toysync:edging", {
  detail: { source: "skilltree", allow: false },
}));
window.addEventListener("toysync:approach", (e) => {
  // { at, density, threshold, share }   the density reached the nudge level (share of the threshold)
});
window.addEventListener("toysync:edge", (e) => {
  // { at, density, threshold, edges }   an edge was taken: the output is held now
});
window.addEventListener("toysync:orgasm", (e) => {
  // { at, allowed: true | false, rhythmic: true | false }
});
```

Each `source` keeps one answer. It matters only in an edging scene (tagged
with *Edging tag*, or switched on in the scene's *Interactive* tab; outside
one nothing is armed): there release is denied (edging armed) while any
source says `allow: false` or no source has spoken, and allowed while all
that spoke say `true`. `toysync:approach` comes once per
climb to the nudge level (only for a level between 0 and 100 %, while armed
and playing), `toysync:edge` once per edge
(`edges` counts them since edging was armed), `toysync:orgasm` whenever one
is detected, `allowed` telling whether edging was off at that moment. `at` is
`performance.now()`. The `edging` part of `toysync:status` says what it is
doing; a change of its phase or edge count is dispatched right away, the
moving density at the pace of the meters. Edging's factor is part of `gain`.

**Sensor readings**

```js
window.addEventListener("toysync:sensor", (e) => {
  // { instanceId: "civet" | "civet:2" | …, name: "DG-Lab Civet", kind: "civet",
  //   pressure: 7.9,        // kPa, relative to the sensor's zero (two decimals)
  //   at: 123456.7 }        // performance.now() when it arrived
});
```

One event per reading of every connected input device, as it arrives (the
Civet: 10 per second), not rate-limited. Nothing is dispatched while no
sensor is connected or its reports have stopped.

**API**

```js
window.stashToySync.version            // 2
window.stashToySync.status()           // the status object above
window.stashToySync.connect("lovense") // from a click handler: may open the Bluetooth picker
window.stashToySync.connect("coyote-v3:2") // a device id works too; a kind means its first device
```

**Legacy (Lovense Sync 0.1), for this version only:** `lovense:status` (the
Lovense status `{ connection, device?, battery?, model?, level?, message? }`)
is still dispatched, and `window.stashLovense` (`version: 1`,
`deprecated: true`, `status()`, `connect()`) still works.

## Safety

- **Nothing exceeds a channel's hard max.** E-stim output lives between first
  felt and comfort max; nudges go to the nudge level; the calibration probe
  never exceeds the device's absolute maximum.
- **0 on pause, seek, stop, leaving the scene and a dropped link.** Output
  only runs while the video is actually playing (not paused, ended, seeking or
  buffering) with a script. In VR the same holds for WebXR's player, and
  going back to the library, the session ending and the contract going away
  stop everything too (see *VR playback*). Every stop sends an explicit 0, and 0 is held a
  little longer than the rate limits so a quick resume can't swallow it.
  Closing the tab sends a best-effort 0.
- **The Shockspot** never goes nearer than 3 mm to the end of its stroke,
  never faster than its top speed, and only between the entry point and the
  depth; it homes (retracts) on every connect and after Reset alarm, and keeps
  still after an alarm until you reset it.
- **Self-timed devices** (TCode, PiuPiu, strokers, the Shockspot) follow the same rules from their
  own clock: they get no program while no scene with a script is open, and
  Stop, Stop all, leaving the scene and closing the tab stop them too.
- **Nudges never escalate.** A nudge is one burst at the calibrated level;
  requests are rate-limited, dropped rather than queued, and never sent
  without an open scene. The nudge edging gives on the way to an edge goes through the
  same limits.
- **Edging only lowers.** A sensor reading never raises the output, and
  while edging is armed without a reading, nothing outputs.
- **E-stim: below the waist only.** Never place electrodes across the chest,
  near the heart, on the head or neck. Not with a pacemaker, heart condition,
  epilepsy or during pregnancy. Start low.
- **Stop** under the player (and on the VR panel) stops and disconnects every device; *Strength*
  caps Lovense output (including snap pulses, minimum level and Test).
- The plugin never powers a device off. Switch it off with its button.
- If anything feels wrong, pause the video, press Stop, or switch the device
  off.

## For driver authors

Drivers implement `ToyDevice` (and, for e-stim, `CalibratableDevice`; for
sensors, `SensorDevice`) from
`src/devices/types.ts` and register a factory once at import time:

```ts
// src/coyote/register.ts
import { registerDriver } from "../devices/registry.ts";
registerDriver("coyote-v3", (ctx) => createCoyoteV3(ctx), { label: "DG-Lab Coyote 3.0", description: "E-stim, two channels" });
```

and `src/index.tsx` imports that module (the spot is marked). The factory gets
a `DriverContext`: `settings()` (the parsed settings, e.g. `estimSpeedMinHz`),
`onSettings(cb)`, `timers`, `now`, and per device:

- `instance`: `{ id, name, ordinal }` (`"coyote-v3:2"`, its current name, 2;
  ordinal 1 = the first of its kind). Keep anything remembered per device
  apart with `instanceStorageKey(key, ctx.instance)` from
  `src/devices/instances.ts` (the first keeps `key`, so upgrades forget
  nothing).
- `claims`: the page-wide registry of which device holds which physical
  device (`isClaimed(key, byInstance?)`, `claim(key, instanceId)`,
  `release(key, instanceId)`; `src/devices/claims.ts`, `instanceClaims()`
  binds it to one instance). Claim the physical id when picking a device,
  release it on disconnect and dispose, skip devices another instance holds
  when reconnecting on your own, and refuse a picked one with
  `alreadyConnectedMessage(name)`.

The `DeviceManager` calls the factory once per device of that kind, calls
`drive(frame | null)` from every engine tick (about every 50 ms while a
scene plays, plus right away on pause, seek and gain changes; not at all
while no scene page is open and no scene plays in VR), fans nudges and stops out, and retries a
dropped link with `resume()` unless the driver sets `selfReconnects`. `src/devices/estim.ts` (`channelIntensities`,
`channelLevels`, `estimFrequencyHz`) and `src/devices/calibration.ts`
(`levelFor`, `validateCalibration`, `loadCalibration` / `saveCalibration`)
hold the shared e-stim maths and storage.

**Optional members** (all in `src/devices/types.ts`):

| Member | Used by |
| --- | --- |
| `mappingTargets()` → `{ id, label, group? }[]` | the Interactive tab's target picker (grouped by `group`) |
| `defaultMapping(channels)` → `{ [channelId]: { target, invert?, min?, max? } }` | the mapping of channels a scene doesn't override; without it DriveFrame devices get the built-in one from *Axis mapping*, self-timed devices start with everything off |
| `actions()` → `{ id, label, run() }[]` | buttons in the navbar menu and on the device's card (TCode: Home, Motion on/off) |
| `settingsPanel` (React component, props `{ device }`) | rendered in the device's card on `/toysync` |
| `setSceneOptions(options)` | DriveFrame devices: the open scene's `options` for the device (undefined without), whenever they change |
| `sceneOptionsPanel` (React component, props `{ device, options, setOptions }`) | rendered in the device's section of the Interactive tab to edit its per-scene `options` (`setOptions(undefined)` removes them) |
| `preview` (React component, props `{ device, program }`) | rendered in the device's section of the Interactive tab (`program` is the device's `DeviceProgram` or null) |
| `testChannel(channelId)` | the Interactive tab's per-channel Test button; without it the button calls `test()` |
| `forget()` | removing a device on `/toysync`: drop the remembered physical device (called after `disconnect()`, before `dispose()`) |

**Input devices** (`sensor: true`, `SensorDevice`; `src/civet/` is one)
measure instead of outputting. They implement `reading()` (the last
`{ pressure, at }`, undefined without one) and `onReading(cb)` (every
reading as it arrives), and put the value for display into
`status().sensor` a few times per second at most. The manager passes every
reading on (`onReading`, labelled with the device; the hook dispatches it as
`toysync:sensor`); `drive()`, `nudge()`, `test()` and `stopNow()` do nothing,
no frames are made for them, and the pages show the reading instead of
meters, Test, Stop and mapping rows (`isSensor()` in `src/devices/sensor.ts`).

**Self-timed devices** (`selfTimed: true`, `SelfTimedDevice`) time their own
output (TCode sends every 10–20 ms) and never get frames. Instead the manager
calls `setProgram(program)` when a scene with a script opens, whenever the
program changes (a live edit in the Interactive tab, a different script, the
device's options), and `setProgram(null)` when the scene closes or has no
script; an unchanged program isn't sent again. A `DeviceProgram` is
`{ sceneId, clock, channels, mapping, options?, gain() }` (mapping and options
are that device's own): `channels` are
every `ScriptChannel` of the funscript (`stroke` with the file's `range`
applied and its `inverted` flag kept as `inverted`; embedded axes with their
own range/inverted applied by the parser), `mapping` the device's effective
mapping without the channels that are off. `clock` is a `PlaybackClock`:
`scriptMs()` = video time (video.js time when available) × 1000 + scene offset
+ *Latency compensation* × rate, undefined without a video; `rate()`, the
playback rate (1 = normal; edging slows the video down; script time then
passes `rate` times as fast as real time, so a driver that extrapolates
between reads or looks a fixed real time ahead multiplies by it); `playing()`; and
`onChange(cb)` with `play`, `pause` (also on waiting), `seek` (also when the
scene offset changes), `ended` and `scene`. It is cheap to call at 100 Hz.
`stopNow()`, `nudge()`, `test()` and `disconnect()` reach self-timed devices
like any other; on pause, seek and stop they must output nothing until the
clock plays again.

**Plugin settings of a driver** go through `src/stash/pluginConfig.ts`:
`readPluginConfig(id)`, `mergePluginConfig(id, patch)` (stash's
`configurePlugin` replaces a plugin's whole map, so this reads, merges and
writes, one merge at a time; a key set to `undefined` is removed) and
`readOtherPluginConfig("TCodePlayer")` for a one-time import. Keep structured
values as JSON strings.

## Other Bluetooth vibrators

`src/blevibe/protocols.ts` holds one table entry per family: the advertised
names the picker offers, the command service and characteristic, per-model
variants (picked by the advertised name: level range, write with or without
response) and the bytes for a level. The protocols follow the community notes
(buttplug.io's device configuration) and how XToys drives the same toys over
Web Bluetooth; none of the vendors publish them. Not every model was tested on
hardware: a model missing from a family's name list can't be picked, and a toy
that connects but doesn't move needs its variant checked. A new family is a new
entry there plus its kind in `BleVibeKind`.

Each toy is sent only level changes (at most one write per 100 ms); Svakom,
Kiiroo and Vibratissimo toys stop on their own, so their level is resent every
second. The battery is read from the standard battery service where a toy has
one. Satisfyer (motor count differs per model), Lelo (needs a button press to
pair), JoyHub and strokers (Kiiroo Keon, The Handy: positions rather than a
level) are in *Bluetooth strokers*.

## Bluetooth strokers

`src/blestroker/protocols.ts` holds the families (names, services and the
bytes for one move: target position and the time to get there; the Kiiroo,
Vorze and ServeU toys take a speed, computed from distance and time with the
formulas XToys uses). They share the Bluetooth link with the vibrators
(`src/ble/link.ts`). Each stroker is self-timed: it reads the scene's script
and clock, and each time the script passes a point it sends the next point and
the time left until it, divided by the playback rate (edging slows the video).
Moves are at least 250 ms apart on Kiiroo and The Handy (XToys' spacing) and
100 ms on Vorze and ServeU; strokes faster than that are thinned out. The
mapping's range and invert set the stroke; Strength and Minimum level don't
apply. Pause, the end of the video and Stop hold the toy where it is. Moves
are timed through a Web Worker, so a background tab doesn't slow them. The latency
setting shifts the script as for every device; Bluetooth adds a little delay of
its own, so a stroker may need a few tens of ms more.

Not covered directly: the Handy's Wi-Fi API (Handy Feeling servers), the
OSSM, NimbleStroker and Fredorch machines (their own, more involved
protocols), and the first Onyx. Intiface Central covers several of them.

## Shockspot

The Shockspot (kind `shockspot`, `src/shockspot/`) is a linear actuator with
its own controller, connected through the USB RS-485 adapter it comes with.
Toy Sync talks to the controller directly over **Web Serial** with Modbus RTU
(19200 baud, 8N1, slave 1), as the [rod](https://github.com/rezreal/rod)
bridge and knock-rod do. Chrome or Edge on a desktop computer, stash over
HTTPS or localhost.

**Connecting.** **Add a device** › Shockspot on `/toysync`, then Connect and
pick the adapter. Toy Sync first asks the controller for its status; a port
that doesn't answer is closed again before anything moves. Then it resets
the alarm, takes control over Modbus, turns the servo on and **homes**: the
machine retracts fully (up to ~15 s). It homes on every connect, because the
controller's "homed" flag can survive a fault. The adapter is remembered and
reconnected without a picker when an interactive scene opens (which homes
again). A dropped link is not retried by itself.

**Stroke.** On the devices page:

- **Size**: 8 or 12 in (200 or 300 mm stroke), the two the Shockspot comes
  in. A larger size than the machine has runs it into its end stop.
- **Entry point** (mm from fully retracted): typed, or found with **Find
  entry point**. The search homes, then moves forward in 5 mm steps; at each
  step the servo lets go for 80 ms and the position is read again. Where the machine springs back by 0.3 mm or more, it
  touches something; 1 mm steps from 8 mm before that pin it down. The machine
  then retracts slowly. **Stop search** (or Stop / Stop all) ends it and
  retracts.
- **Depth** (mm beyond the entry point): how far the script goes. When entry
  point + depth runs past the end of the stroke (less 3 mm kept off the end
  stop), the page says how much fits and asks to move the machine closer and
  find the entry point again, or to choose a smaller depth; until then the
  script uses what fits.
- **Deepest at**: script bottom (0, default: a POV video's 0 is all the way
  in) or top (100).
- **Top speed** (10–500 mm/s, default 300).
- **Ease in** (0–10 s, default 2.5): see *Pause and easing in*.

**Mapping.** *Position* gets the main script by default; the scene's range and
invert apply as for every stroker. *Softness* is optional: a channel mapped to
it sets the softness while the script plays (0 = snappy, 100 = soft). Without
one, the scene's **Softness in this scene** (Interactive tab, scene option
`softness`) applies, else the device's **Softness** (default 50 %).

**Motion.** Like the Bluetooth strokers the machine follows the script itself:
at every script point it is sent the next one, at least 50 ms apart. The
controller only moves in trapezoids: it accelerates, cruises and brakes at one
acceleration. Softness picks that acceleration, from 0.5 G (0 %) to 0.05 G
(100 %), log-scaled. The cruise speed is chosen so that the move arrives at the
script's time; when the distance can't be covered that fast (too soft, too
fast a stroke or the top speed), the stroke is shortened rather than arriving
late. The controller has no S-curve for these moves (see below), so a soft
setting is what rounds off the turns.

**Pause and easing in.** Pause and the end of the video brake the machine where
it is, then lets go: once it stands, the servo goes off, so the rod gives way
when pushed (the controller keeps counting where it is). Meant for a machine
lying flat or slanted; standing upright, its rod would sink under a heavy
attachment. Play or a seek takes hold again first (servo on, checked; if it
doesn't come
back the machine says so and **Reset alarm** homes it). Then it **eases in**:
for the *Ease in* time after play, a seek or Reset alarm, the acceleration
starts at the softest (0.05 G) and the speed at 50 mm/s and both rise to the
settings. Moves still aim at the script's next point on time; those that can't
get there that softly are shortened, so the strokes grow from small to full
on the script's beat instead of the machine jumping back in.

**Stops and alarms.** Leaving the scene, an edging hold, Stop and Stop all brake
the machine where it is (the controller's deceleration stop). Disconnect
brakes and turns the servo off. When the controller raises an alarm (or its emergency
stop is pressed), Toy Sync sends nothing more and says so; **Reset alarm** (on
its card and in the navbar menu) resets, turns the servo on and homes again;
playback goes on with the next play or seek.

**No holding brake.** The controller has a holding brake and reports it as
engaged when the servo is off, but on the Shockspot the rod still moves
freely by hand (found on the hardware by the rod project). So Toy Sync never
uses the brake: servo off means the rod is loose, during a pause, while
finding the entry point and after disconnecting. Only the servo holds the
rod.

**Why there is no S-curve.** Some sources list control-flag bits for S-motion
and a delay filter in the move command. On this controller those bits are
reserved: setting any of them makes it refuse the move with alarm `0x00A3`
(tested on the hardware by the rod project, and matching the controller
maker's Modbus manual, which defines only push and incremental bits there).
The maker's S-motion exists only for moves stored in the controller's position
table, which can't follow a script. So every move is a trapezoid; rod softens
the start of each move by sending a few slower moves first, Toy Sync by a
lower acceleration.

**3D preview.** The scene's Interactive tab has **Show 3D preview** for the
Shockspot, as for TCode: the machine in 3D (drag to rotate, scroll to zoom)
with rings at the entry point (green) and the depth (orange), and in red what
the chosen depth asks for beyond the stroke; the motor at the back glows teal
while it is on (as the machine reports it) and the rod turns blue while the
machine has let go. Under it a timeline shows the script for the next 4 s and
the rod's path over the last 2 s, so shortened strokes and easing in show. With
the machine connected it mirrors the machine; without one it simulates it with
the same settings, moves, pauses and easing (Test works too). The view is a
bundle of its own (`vendor/shockspot3d.js`, three.js inside, ~520 KB, ~135 KB
compressed) loaded only when first opened. It draws only when the rod moves
or the view is dragged; the timeline redraws at most 20 times a second.

**Background tabs.** Browsers hold a hidden tab's timers back to about once a
second. The Shockspot and the Bluetooth strokers time their moves and status
reads through a small shared Web Worker (as the Coyote does its packets), so
stash playing in a background tab or window doesn't slow them down.

Not tested by the author on the machine through Toy Sync; the protocol is the
one rod uses on the hardware.

## Intiface Central

[Intiface Central](https://intiface.com/central) is a free desktop app that
connects to toys itself (Bluetooth, USB, serial) and offers them on a local
WebSocket server speaking the Buttplug protocol. Toy Sync talks to it as a
Buttplug client (`src/intiface/`), so every toy Intiface supports works,
including the ones above that have no driver of their own.

1. Install Intiface Central, press **Start Server**, and turn on (or connect)
   the toy there.
2. On the /toysync page add an **Intiface vibrator** or **Intiface stroker**
   device and press Connect.

- The vibrator follows the same level rule as the other vibrators (Strength,
  Minimum level) and sends it to every *Vibrate* and *Oscillate* actuator of
  the toy (pumps and constrictors are left alone), on the toy's own steps,
  only when it changes, at most every 100 ms.
- The stroker is self-timed like the Bluetooth strokers and sends each script
  point as a `LinearCmd` (position and time), at least 100 ms apart.
- Each device takes one toy: the one it used last time (remembered by name),
  else the first free one that can vibrate or stroke. Add one device per toy;
  they share one connection. While Intiface is scanning, a toy turned on later
  is picked up by a device waiting for one.
- Server address: the *Intiface Central server address* setting, default
  `ws://127.0.0.1:12345` (Intiface on the same computer). An https stash page
  can only reach a server on another computer over `wss://`. The connection
  comes back on its own after Intiface restarts.
- Battery is read every minute from toys that report it.

## Lovense protocol notes

Lovense doesn't publish its BLE protocol; this follows the community
documentation (e.g. buttplug.io). Toys advertise as `LVS-…` (newer) or
`LOVE-…` (older). Service UUIDs differ by model, so the picker requests every
`XX300001-002Y-4bd4-bbd5-a6920e4c5653` (XX = 40–5f, Y = 3, 4) plus
`0000fff0-…` and Nordic UART `6e400001-…`. The first service with a writable
characteristic is used (TX = `…0002…` / `fff2` / `6e400002`, RX =
`…0003…` / `fff1` / `6e400003`, falling back to the characteristic
properties). Commands: `DeviceType;`, `Battery;`, `Vibrate:N;` (0–20, all
motors). Only a few well-known model letters are named (S Lush, Z Hush, P
Edge, W Domi, A/C Nora, B Max, O Osci, L Ambi, ED Gush); others show the
letter.

## Development

```bash
npm install
npm run check      # typecheck, tests (node --test, fakes only), bundle
./build.sh         # dist/: plugin zip + index.yml (a stash plugin source)
```

Every push to `main` type-checks, tests, builds and publishes the package
source to GitHub Pages (`.github/workflows/release.yml`).

Node 22 runs the TypeScript tests directly (type stripping), so the code uses
erasable syntax only. React comes from `window.PluginApi` at runtime and is
never bundled.

## License

AGPL-3.0-only, like stash.
