# What's new

Notable changes, newest first. Each entry links the PRs and the doc that covers
it in depth. The full history is in the git log and [`WORKLOG.md`](../WORKLOG.md).

## January 2027

### App 1.26.0

Splanc follows quick changes now: the last effect you tap is the one that plays, and the app
says how many lamps have it. Lamps need no update for this.

#### New

- **The button you tapped shows how the lamps are getting on:** "Starting on 3 lamps…", then
  "Playing on 3 lamps", or "Playing on 2 of 3 lamps so far · Kitchen hasn't answered yet". In
  the effect sheet, the editor and Show mode. Loops, scenes and stored looks say how many lamps
  took them, too. (#2686, #2687)
- **"Localize room…" also offers fixtures that aren't on your bridge.** You can pick any saved
  fixture that the app can reach. (#2697)
- **What a firmware version changes, before you update.** The update sheet links to the
  version's notes and says if a lamp can't go back to its old version without a USB cable.
  (#2683)
- **Before the mesh changes its keys, the app names the lamps that don't answer.** This is
  about "Revoke" and "Block it for good…": a lamp that is off at that moment has to be removed
  from the mesh and added again. The question updates itself when a lamp is back. (#2690)

#### Fixed

- **Tapping several effects quickly on a mesh:** the last one plays. Before, it could be
  refused with "the mesh is busy". (#2686)
- **One lamp out of reach no longer holds up the others for long.** They switch after about 1.5
  seconds instead of up to 12. (#2686)
- **An app that is open but not used no longer blocks a lamp.** A second phone or the Splanc
  bridge gets the lamp within seconds. Before, the Effects page kept its lamp busy all the
  time, and every other page did so if the lamp was in a mesh. (#2767)
- **Loops and scenes half made are safe.** The lamp stays with you for 5 minutes after your
  last touch. If another phone has it when you come back, your changes are still there: tap
  Save, and the app connects to the lamp again or says that the lamp is in use. (#2773)
- **After an interrupted update,** "How to bring it back" is on the lamp's page at once.
  Before, you had to cancel the connection first. (#2703)
- **The power switch in a mesh says that it's for one lamp only.** (#2687)
- **Switching a lamp on or off in the app:** its page no longer stays at "Turning on…" or
  "Turning off…" once the lamp is done. (#2748)
- **Installing firmware that is too old for the lamp:** the app explains it in a sentence
  instead of a code. (#2683)
- **Color correction after a lamp restart:** the page says when the curves shown may not be the
  lamp's own, and asks before it replaces them. Before, it showed the standard curves without a
  word. (#2706)
- **Effect editor:** comments and strings are colored the way the compiler reads them. (#646)

#### Known issues

- Show mode, the mesh map and the Mesh section on a lamp's page still keep their lamp for as
  long as they are open and the screen is on. Close them when someone else needs the lamp.
  (#2774)
- If a lamp plays an effect later than the others, the app can still say that it "hasn't
  answered yet". (#2679)
- After a restart, a lamp can't say which color curves it uses. Its light is right. The fix
  comes with a later firmware version. (#2706)
- If a second app or an AI assistant uses the same lamp while you save to the whole mesh,
  saving can fail, or the app can report an error although it was saved. Close the other one,
  check whether it was saved, and save again if not. (#2674)

### Firmware 1.20.0

Scenes for a whole mesh, meshes that hold together better, and lamps that stay reachable when
something goes wrong. Update the app first, then the lamps, and all lamps of a mesh together.

**This version contains important security fixes. Please update every lamp, whatever version it
has now.** What was possible, and what to check, is at the end of this entry.

**There is no way back over the air.** Once a lamp works on 1.20.0, it takes no older version
over Wi-Fi or Bluetooth any more; going back then needs a USB cable.

#### New

- **Scenes.** One cue switches every lamp of a mesh at the same moment, each to its own effect
  and brightness. Make them in the effects library and start them from Show mode, a loop, a
  schedule or an AI agent. (#1571)
- **One lamp moves the others.** Effects on every lamp can follow the motion sensor of one lamp
  in the mesh. Tilt a rock, and the lamps around it react. (#1543)
- **Connect to any lamp of your mesh,** also one this phone has never saved. (#1552)
- **Lamps without your Wi-Fi.** A lamp you invited can stay in the mesh without knowing your
  Wi-Fi password. (#1217)
- **Touch to join.** A lamp with a touch sensor takes an invitation when you touch it, so you
  don't have to switch it off and on. (#1160)
- **Forgot the kiosk password?** The lamp's power switch is a way back in; the app shows the
  steps. You can turn this off in the kiosk setup. (#2415)
- **Faster effects on ESP32-P4 lamps.** Most effects are computed about twice as fast. (#924)
- **New board:** Seeed XIAO ESP32-C6, with its antenna switched on properly. (#1535)

#### Meshes hold together better

- **Lost messages are sent again,** for changes and for shared effects. Until now a shared
  effect could start 12 seconds late because one message got lost. (#1709 #2340)
- **A lamp that was off catches up** with the effect or scene it missed, the next time the app
  is connected to its mesh. (#1958)
- **What you choose last stays.** An older share or a waiting scene no longer replaces it.
  (#2329)
- **Lamps find their mesh again** when they have lost the router or are on another Wi-Fi
  channel. (#2342)
- **Rooms with more than nine lamps** keep one shared time. (#2390)
- **A time or time zone you set** wins on every lamp of the mesh. (#2102)

#### Lamps stay reachable

- **Safe start.** A lamp that can't start with its settings starts without them, so you can
  correct them in the app. Nothing is deleted. (#1880 #1894)
- **A lamp left in an old mesh** no longer needs a USB cable, for example when the phone that
  made the mesh is gone. Switch it off and on six times: for two minutes the app can take it
  out of that mesh or add it to another. Until then the switching changes nothing. The app
  shows the steps. In those two minutes, another app in range could do it too. (#2639)
- **Ethernet and many LEDs on an ESP32-P4 lamp** no longer cost it its Wi-Fi and Bluetooth.
  This was a known issue in 1.19.5. (#1638 #2057)
- **ESP32-P4 lamps:** if a new program for the Wi-Fi chip doesn't start, the lamp puts the
  previous one back by itself. (#2381)
- **Restarting a lamp right after an update** no longer leaves an ESP32-C6 lamp waiting in its
  updater. (#2336)
- **A phone that went quiet** no longer keeps everyone else off a lamp's Wi-Fi. (#1967)
- **An effect with a very long loop** gets slow, but no longer blocks the lamp. (#2308)
- **The lamp notices when its router vanished or restarted,** and joins again. (#2138)
- **Storage the lamp can't read** is left alone instead of being erased, and the app says so.
  (#2056)

#### Smoother light

- **Changing an effect no longer freezes the animation.** Very heavy effects can still slow
  down a little while the lamp saves. (#2583)
- **ESP32-P4 lamps keep playing smoothly** while they save or receive an update. (#2082)
- **Strips with WS2812B-V5, WS2813 or WS2815 chips** no longer skip a frame now and then. This
  was a known issue in 1.19.5. (#1708)

#### Splanc bridge

- **The bridge's software 1.20.0 passes lamp messages on,** so the app can use the bridge's
  fixtures like any other. (#2053)
- **It finds a lamp that joins your network later.** (#2252)
- **A slider's last move** still arrives when a lamp reconnects at that moment. (#2568)
- **This update doesn't close the bridge's own security gaps.** Its fix comes later; see the
  end of this entry.

#### Before you update

- Update the app first, then the lamps. Update all lamps of a mesh together.
- **Keep the lamp and your Wi-Fi switched on until the update is done.** If either goes off
  during this update, an ESP32-C6 lamp can stay in its old updater, which only knows your
  stored Wi-Fi and has no Bluetooth.
- **If a lamp doesn't come back and its old Wi-Fi is gone,** set up a 2.4 GHz network with WPA2
  and exactly the same name and password, and give the lamp about two minutes to join. Then
  open the lamp's page in the app. If it keeps trying to connect, tap "Cancel connection". Then
  choose "How to bring it back" and follow the steps there, or connect to the lamp's address,
  which the router or the phone's hotspot settings show. An Android phone's hotspot worked in
  our tests, on one test lamp; we haven't tried an iPhone's. Without the old name and password,
  the lamp needs a USB cable.
- **ESP32-P4 lamps on 1.19.3 or older that have the direct connection to their Wi-Fi chip (a
  wire inside the lamp).** Update one lamp that you can reach first, and leave its power on
  until it is back and the app no longer shows an update pending for its Wi-Fi chip. Then
  update the others. In the last step, the lamp writes its Wi-Fi chip's program through that
  wire. If the wire doesn't respond at all, nothing is changed and the lamp keeps working. If
  it fails during the write, the lamp has no Wi-Fi and no Bluetooth until someone opens it. We
  tested this step with earlier builds, not with the final files.
- Your Wi-Fi, map, effect, slider settings, LED setup, mesh and lamp name are kept. As with any
  restart, master brightness goes back to full.

#### Known issues

- **Update all lamps of a mesh together.** Until then, a lamp on 1.19.5 can ignore a newly set
  time for up to about 10 minutes, and in rooms with more than nine lamps effects can jump.
- If an ESP32-P4 lamp has no direct connection to its Wi-Fi chip (ESP32-C6) and runs 1.19.3 or
  older, the Wi-Fi chip stays on its old program after this update. The lamp keeps working and
  the app tells you, but the chip needs one update over USB; later updates work over the air
  again. We know this from the code and a simulator; it hasn't been tried on a lamp.
- If you try to install a version older than 1.20.0, app 1.25.1 shows a code instead of a
  sentence. The lamp is unchanged and keeps working. A clearer text comes with the next app.
- After a restart, the lamp keeps using your color correction, but the app's color correction
  page shows the default curves. If you save there, you replace your own curves. Set them all
  again before you save. This is also the case in 1.19.5. (#2706)
- Blocking a lamp for good, or taking back someone's access, changes the mesh's key. Switch on
  all your lamps first: a lamp that is off or out of reach at that moment has to be removed and
  added again. The app says so.
- After a restart, rejoining Wi-Fi can occasionally take about 4 seconds longer. (#2185)
- If the router was away for more than about ten minutes and comes back on another Wi-Fi
  channel, lamps without their own connection to it need a while to follow. By our calculation
  it typically takes about 5 minutes, and with three or more lamps mostly under 10. With only
  two such lamps it can take up to 20 minutes, with poor reception in rare cases up to
  about 40. Their effects keep running.
- While a lamp looks for its lost mesh, it can miss some commands if more than one is sent per
  second. The app says when a lamp didn't answer. (#2570)
- A lamp that is alone in its mesh can show as waiting for a while; it stays a member, and
  Admit appears as soon as another lamp asks to join.
- A lamp that has left its mesh, or was removed from it, doesn't show up under Nearby again
  until it has been switched off and on (tested with a software restart). You can also connect
  to it directly and add it that way. (#2127)
- A lamp that is too far away for Wi-Fi between lamps, but still reachable over Bluetooth, can
  accept an invitation and then not join at all, or drop out of the mesh within about 20
  seconds. Move it closer to another lamp of the mesh. A phone can still connect to it
  directly.
- If you invite a lamp again that has left its mesh, the app can say "Joined" although the lamp
  isn't in the mesh yet. If the lamp still shows under Nearby as ready to join two minutes
  later, invite it again. (#2715)
- If you share an effect right after starting a scene, the scene can replace it; just choose
  the effect again. With the app this can happen for about 1.5 seconds. An AI agent can start
  scenes with a longer delay (up to a minute), and then it can happen until the scene starts.
  (#2287)
- If you pick an effect on a lamp while it can't reach its group, the group's look can replace
  it when it comes back; pick it again then. (#2425)
- If you change a group's look while the mesh's gateway lamp is off, and that lamp was updated
  from 1.19 and hasn't stored a group look since, the group can go back to the older look when
  it comes on again. Choose the look for the group once more. (#2347)
- A phone or tablet can lose track of a lamp's name (the one ending in `.local`), for example
  after the lamp was off. If the lamp also has a new address, the app may not find it. Turn the
  phone's Wi-Fi off and on, or choose "Find it over Bluetooth" on the lamp's card. In Safari on
  an iPhone, only turning the Wi-Fi off and on helps. (#2168)
- If a lamp can't save a new map, for example because its storage is full, the app still says
  that it was sent. The lamp shows the new map until its next restart; then the old one is
  back, or none. Make room on the lamp and send the map again. (#2169)
- LED groups are lost if saving a new map fails. If the app has them saved with the map, send
  the map again; otherwise make them again. (#2177)
- If a lamp's storage is completely full, it can pause for about 2 to 3 seconds at start or
  when joining a mesh. Removing saved looks then can make it answer slowly, usually for about
  half a second per look, up to about 1.7 seconds. The LEDs keep running. (#2474)
- An ESP32-C6 lamp with about 1,400 LEDs or more that isn't in a mesh yet may not be able to
  join one, even with "Join anyway". Set a lower LED count (for example 700), restart the lamp,
  let it join, then set the count back. Lamps already in a mesh aren't affected. (#2665)
- Very heavy effects can run slower while a lamp has a lot of network traffic. (#2672)

#### Not tested

- **A real power cut.** Our test boards can only be restarted, not switched off. That goes for
  saving, updating, the kiosk's way back in and the way out of an old mesh.
- **The direct wire to an ESP32-P4 lamp's Wi-Fi chip, with the final files.** On our test board
  that wire no longer works. Earlier builds wrote the chip through it, also after restarts in
  the middle.
- An ESP32-P4 lamp with a network cable plugged in.
- **Splanc MAX with this version:** neither the update nor normal use.
- **A whole night or longer without a break.** The longest run was 5 hours, with three lamps in
  one mesh, on a build shortly before the final one.
- How lamps find their mesh again after the router was away for a long time, and the commands
  they miss meanwhile: only in the simulator and by calculation.
- The way out of an old mesh on an ESP32-P4 lamp.
- A sensor driver that the lamp refuses while another one runs: only on a computer.
- Lamps with a weak signal: no run of their own with this version.

#### Security fixes

##### In short

- **Who:** every Splanc lamp with firmware older than 1.20.0, and Pi bridges with image 1.4.0.
- **What could happen:** somebody near a lamp could crash it, take it over, or make it join a
  false Wi-Fi network.
- **What to do:** update the app, then every lamp to 1.20.0, all lamps of a mesh together.
- **Pi bridge:** its fix comes later, with a bridge system update. Until then, take it out of
  the mesh if you want to be safe.
- **Lamp in kiosk mode in a public place:** visitors could change some settings. Check them
  after the update (list below).

##### The details

1.20.0 closes several gaps. For most of them somebody had to be near the lamp, within radio
range. They needed neither your Wi-Fi password nor the app. We found the gaps ourselves. We
have had no report of misuse.

##### What was possible

|     | What                                                                 | Versions                                             | Who could do it                                                 |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| 1   | Take over a lamp in a mesh                                           | 1.15.0 to 1.19.5; Pi bridge 1.4.0                    | Anyone in radio range                                           |
| 2   | Draw a lamp into a false Wi-Fi network                               | 1.0.0 to 1.19.5                                      | Anyone in radio range                                           |
| 3   | Crash a lamp while it joins Wi-Fi, possibly run their own code on it | 1.0.0 to 1.19.5                                      | Anyone in radio range                                           |
| 4   | Disturb a mesh so that commands don't arrive                         | 1.15.0 to 1.19.5; Pi bridge 1.4.0                    | Anyone in radio range                                           |
| 5   | Make a lamp act on a recorded Wi-Fi message again                    | 1.0.0 to 1.19.5                                      | Anyone in radio range                                           |
| 6   | Change the owner's settings on a lamp in kiosk mode                  | 1.13.0 to 1.19.5 (ESP32-P4 lamps: more, from 1.15.0) | Anyone connected to the lamp, such as a visitor                 |
| 7   | Disturb a lamp's memory with a damaged effect                        | 1.0.0 to 1.19.5, ESP32-C6 lamps                      | Anyone who may send the lamp an effect, kiosk visitors included |

**1. Taking over a lamp in a mesh.** A stranger could put themselves in your place as the
mesh's administrator. The lamp then followed them and no longer followed your mesh, even after
a restart. Lamps in no mesh were not affected by this point. _Now:_ a lamp doesn't change its
administrator because of a radio message. The one exception is the two minutes after somebody
has switched it off and on 6 times (see step 6 below).

**2. A false Wi-Fi network.** An access point that only copied your network's name could get a
lamp to join without knowing your password. Whoever ran it could then reach the lamp as if they
were on your Wi-Fi. We found no way to read your Wi-Fi password from the lamp like this. _Now:_
the lamp joins only a network that proves it knows your password.

**3. An oversized message while joining Wi-Fi.** One such message crashed a lamp in our test.
From the way it crashed we must assume that somebody could also run their own code on the lamp.
We have not shown that and did not try to. _Now:_ the lamp throws such messages away.

**4. Disturbing a mesh.** Somebody who only claimed to belong to your mesh could make its lamps
leave it and ask for a new key. Commands sent over the mesh then didn't arrive. They could also
hold up new effects and appear in your list of lamps. Lamps on your own Wi-Fi could still be
controlled directly. _Now:_ a lamp keeps its place and its key, and only lamps that hold your
mesh's key appear in the list.

**5. Repeated messages.** Somebody could record an encrypted message on its way to a lamp and
send it again, and the lamp acted on it again. They could not read or change it. The app's own
connection was not affected; live control by OSC was. _Now:_ a lamp takes each message only
once.

**6. Kiosk mode.** A person connected to a locked lamp could change some of the owner's
settings with crafted messages. On lamps with an ESP32-P4, that included the lamp's name and
its Wi-Fi settings. The lock itself could not be turned off this way. _Now:_ the lamp checks
the whole message, and an ESP32-P4 lamp checks on both of its chips.

**7. Damaged effects.** A damaged or specially made effect could write outside its own part of
the lamp's memory. That can crash a lamp, and we can't rule out more. _Now:_ an effect stays
inside its own memory.

The MAX controller is not affected by these points: it has no mesh and no kiosk mode, its Wi-Fi
is handled by Linux, and it runs effects in another way. It doesn't need this update for
security.

##### What to do

1. **Update the app.**
2. **Update every lamp to 1.20.0,** whatever version it has now. Read "Before you update" above
   first. In a mesh, one lamp left on an older version can still be taken over and can hold up
   effects.
3. **ESP32-C6 lamps: also let the app install the new updater.** It is a second, separate step.
   Until then, points 2 and 3 stay open while the lamp is in its old updater.
4. **ESP32-P4 lamps: check that the Wi-Fi chip was updated too.** If the app says that the chip
   is out of date, has an update pending or can only be updated over USB, points 1 to 5 stay
   open on that lamp until the chip is updated, and so does the part of point 6 about its name
   and Wi-Fi settings.
5. **Pi bridge with image 1.4.0:** the fix comes with the next bridge system update. Installing
   firmware 1.20.0 on your lamps does not update the bridge's own part in the mesh. If you want
   to be safe until then, take the bridge out of the mesh. It still reaches the lamps on your
   Wi-Fi, but not lamps that are only in the mesh.
6. **If a lamp no longer follows your mesh after the update:** switch it off and on 6 times, on
   for about 3 seconds each time. It blinks, and its first light pulses for 2 minutes. In that
   time open it in the app, take it out of its mesh, and add it to yours again while you are
   still connected to it, or after switching it off and on. Taking it out also works on a
   locked kiosk; to add it again, unlock the kiosk first.

##### If your lamp was in kiosk mode in a public place

Check these after the update. Somebody may have changed them before it, and the update does not
change them back:

- the lamp's name and its Wi-Fi settings
- its color correction: set it again, because the app may not show the lamp's own values
- LED settings: pins, type, order, number
- camera capture settings, and the sensor's mounting and calibration
- saved looks
- stored effects (from 1.15.0): delete any you don't recognize. If one looks different from
  before, load your own again
- power settings (from 1.16.0)
- location and time servers (from 1.18.0): "Use automatic time" on the app's clock card resets
  the time servers and the clock chip, but not the location

If the lamp says it has no room, delete saved looks and effects you don't need. The Wi-Fi
password, groups, schedules, loops, scenes, the map and the firmware could not be changed
through the gaps in the kiosk lock that all lamps had. On ESP32-P4 lamps the Wi-Fi details
could be replaced, so check which network such a lamp is on.

##### What stays open

- **Lamps in no mesh.** Such a lamp joins an open mesh it hears, by itself, and since 1.19.4 it
  also accepts the first invitation from any mesh nearby. Whoever runs that mesh can then
  control it. Both are meant to work this way; open meshes have done so since 1.18.0. With two
  or more lamps you can stop it at once: in the app, open one lamp's device details, tap
  **Create a mesh** and pick your lamps. A single lamp can't be protected this way yet.
- **Lamps waiting for approval.** Somebody in range can keep such a lamp waiting. It joins once
  they stop.
- **Invited or approved lamps.** They don't get the mesh's secret, so they can't fully check
  who answers them when they first join. "Add" in the app gives a lamp the secret. We plan to
  close this in a later version.
- **Going back to an older version.** A lamp that works on 1.20.0 refuses older versions over
  the air. That prevents accidents; it is not a complete barrier against somebody who does it
  on purpose. A lamp that keeps crashing still takes an older version, so that it can be
  repaired.
- **ESP32-P4 lamps with a fault.** While such a lamp isn't running normally, its kiosk lock
  doesn't fully apply.
- **OSC and kiosk mode.** Anyone on the same Wi-Fi as the lamp can move an effect's sliders by
  OSC, also while the kiosk is locked. Give visitors a separate guest network.
- **Radio.** Somebody in range can always jam the radio or delay a lamp's joining.

### App 1.25.1

Fixes saving to a whole mesh. Lamps need no update for this.

- **Saving to the whole mesh works on the first tap** after a reconnect, after a lamp restart,
  or after another device looked at the mesh. Before, it could fail with "this connection
  cannot control the mesh" until the app had connected to the lamp again. This applies to
  loops, schedules, scenes and kiosk settings. (#2674)
- **"Saving the loop…" appears at once** when you tap Save. (#2674)
- **If no other lamp of the mesh answers,** the app says so and saves nothing, so you can try
  again. (#2674)
- **If saving fails, you see the reason once,** on the page where you save. Before, the same
  message also covered the buttons. (#2674)
- **Known issue:** if a second app or an AI assistant uses the same lamp while you save to the
  whole mesh, saving can still fail, or the app can report an error although it was saved.
  Close the other one, check whether it was saved, and save again if not. The fix for this is
  part of the lamp's firmware and comes in a version after 1.20.0. (#2674)

## December 2026

### App 1.25.0

Gets your lamps ready for firmware 1.20.0, and says more clearly what is wrong when a lamp
doesn't do what you expect. Update the app first, then the lamps.

#### Ready for firmware 1.20.0

- **The update brings the newer updater too.** The updater is the small part of the lamp that
  installs updates. After the firmware, the app puts the newer one on the lamp and shows both
  parts in one list of steps. The light goes off a few times. If you put it off, the lamp
  works normally, and its page offers to finish later. This part needs Wi-Fi. For ESP32-C6
  lamps. (#2619)
- **An interrupted update can be finished over Bluetooth,** also when the lamp's Wi-Fi is
  gone. For lamps that have the newer updater. (#2423)
- **Updating a lamp locked in kiosk mode works.** The app unlocks it with the password it
  keeps, and the lamp is locked again afterwards. Without the password, the app says at once
  what to do. Before, the update only waited. (#2619)
- **Clean up saved looks.** If a lamp has no room for another look, the app shows the looks
  of effects it doesn't know, and you choose which ones to remove. (#2393)
- **Forgot the kiosk password?** A locked lamp's page shows how its power switch opens it
  again. You can turn this off in the kiosk setup. (#2415)
- **A lamp left in an old mesh** can be taken out without a USB cable. Its page shows the
  steps. (#2639)
- **ESP32-P4 lamps:** a lamp that couldn't start and is waiting for an update says so and has
  an Update button. (#2460)

#### Maps and previews

- **The map page says when the lamp doesn't have the map,** why, and has a button to send it
  again. The line stays until the lamp has confirmed the map. (#2563)
- **Previews know the lamp's LED groups.** Effects that use groups now look right in the
  editor, the effects list, Show mode and Acid Mode, and the AI sees them the same way.
  (#2579 #2611)

#### Meshes

- **A lamp that can't hear the others** says so in words, and what helps: move it closer, or
  check that the others are on. (#2602)
- **A lamp with an older mesh key** says so, and you can remove it and add it again. A lamp
  that is still joining can be removed too. (#2439)
- **A lamp that can't join its mesh** says after a minute that it isn't in yet, and what to do:
  remove it and add it again. (#2452)

#### Bringing a lamp back

- **An Android phone's hotspot works too,** if you don't have a second router. The page
  shows the steps and where to find the lamp's address. (#2411)

#### Fixed

- The setup for a new fixture no longer opens for a lamp that is already set up. (#2424)
- With an effect that has very many controls (about 15 or more), the app no longer keeps
  reconnecting. With firmware up to 1.19.5 the connection can still drop twice; then the app
  says that it can't show this effect's controls. (#2432)
- The app asks for access to MIDI devices only if you have set up a controller. (#2601)
- The AI's cost hints for an effect no longer name work the effect doesn't do. (#2564)
- If a lamp refuses a firmware version for a reason the app doesn't know, the app now says what
  to do and shows the code. Before, you saw only the code. (#2619)
- A lamp that can't go back to an older firmware version now says why. (#2367)
- Settings, Splanc AI credits and About link to the privacy notice. (#2528)

### App 1.24.0

Updates get through on shaky Wi-Fi, and the app helps you more when a lamp was off or got
stuck.

#### Safer updates

- **The app checks the Wi-Fi before an update.** For 30 seconds it watches whether the
  lamp's connection holds. If it doesn't, the app says what it saw and what helps. You can
  check again, skip the check or update anyway. (#2279)
- **An update waits for your lamp.** If the lamp is disconnected when you start, the app
  waits up to 3 minutes for it instead of failing at once. If the transfer stops, it goes on
  by itself once the lamp is back, for as long as the page is open. (#2279 #2343)
- **Start without updating.** A lamp that sits in its updater but still has working firmware
  can simply be started again. (#2279)
- **The screens that bring a lamp back work without internet,** for example when your phone
  is the lamp's hotspot. Open the app once while you're online so it can store them. (#2296)

#### When a lamp was off

- **The app names the lamps that missed a change.** Save a schedule, loop or scene for the
  whole mesh while a lamp is off, and the app says which one didn't get it. The lamp's
  Events show it too. (#2194)
- **Schedules catch up.** Once the lamp is back, its Events offer to send it the rule it
  missed. (#2238)
- **Pausing a schedule rule now pauses it on every lamp** when "Control the whole mesh" is
  on. Before, only the connected lamp stopped. (#2194)

#### Clock

- **See where a lamp gets its time.** The clock card shows its time servers and its clock
  chip. "Use automatic time" puts both back to automatic. For lamps on firmware 1.18.0 or
  newer. (#2385)

#### Splanc AI

- **The app asks before your first request with Splanc AI credits goes to Anthropic,** and
  says what is sent. If you already use credits, you're asked once too. (#2357)
- **Delete problem reports you sent:** Settings, AI, Sent reports. (#2365)
- Sign-in with Apple or Google is only offered while it's available. (#2356)
- The recovery email page now says that a hint of your address is kept too. (#2349)

#### iPhone and iPad

- The app asks when a lamp's certificate changes. (#2416)
- If a public address has no valid certificate, the app says what to do. (#2417)

#### Fixed

- In the tile view, effects and maps sit side by side again. (#2297)
- On an open foldable or an upright tablet, the column on the right has more room for its
  sliders. (#2314)
- Two diffuse capture settings that no longer did anything are hidden. (#2316)
- If you add a lamp to a Wi-Fi network without a password, the app says that most lamps
  can't join one yet. (#2273)
- A sensor that doesn't start for lack of memory gets advice that helps: restart the lamp.
  (#2277)

### Agent: deploys start in step

- **`deploy_effect` on several fixtures starts them on the same frame** (D-650). It loads
  the effect on every fixture first, while the current effect keeps playing, then switches
  all of them on one scheduled frame of their shared clock. Before, each fixture started
  when its own upload finished. The result's `start` lists any fixture that couldn't be
  scheduled (older firmware starts on arrival) or failed; the others still start together.
  A single fixture deploys as before.
- An effect with `state` runs on deck B after such a deploy (moving it would restart its
  state). A copy on deck A is what a reboot brings back. With firmware that holds an
  upload for its start (`fx_hold`), every such deploy loads onto deck A on the shared
  frame instead: persisted and JIT-compiled, stateful effects included.
- **Meshes go through their gateway.** Deploys, crossfades and rollbacks reach a mesh's
  fixtures through one of them, on the same frame as everything else. A crossfade is one
  glide every fixture advances on every frame (firmware `xf_ramp`), so it is smooth and
  in step with nothing sent while it runs. A deploy's and a rollback's start values land
  with the switch, on the same frame (firmware `fx_values_for`).

## November 2026

### MIDI: 14-bit controls, colours and vectors on knobs

- **14-bit knobs and NRPN are detected automatically** (#665). A CC pair
  (CC n + CC n+32) or an NRPN parameter gets 16,384 steps instead of 128; plain
  7-bit controls work as before, and a knob you already learned keeps its binding.
- **Colour uniforms are MIDI-mappable** (#666): one knob on the hue (saturation
  and value held), three knobs as hue/saturation/value, or red/green/blue. The
  Uniforms pane's MIDI rows bind a knob to a colour's hue; ✨ Remap (and the AI
  in chat and Acid Mode) offers all three options and also maps vector and matrix
  uniforms one knob per component. The app converts HSV to RGB, so no firmware
  update is needed.

### Effect language: state initial values and `init()`

- **`state float level = 0.5;`** gives a state variable its starting value
  (scalars, vectors, matrices). The value is a constant (`0.5`, `vec3(0.1, 0.2, 0.3)`);
  starting values that come from a uniform or `time` go in `init()`. A state
  without one still starts at zero.
- **`void init() { ... }`** runs once when the effect loads, before the first
  `update()`: seed arrays and agents there instead of a hand-rolled
  `state bool inited;` flag.
- Plain bytecode, no firmware update needed: it runs the same on the device,
  the JIT and the editor preview, on old firmware too.
- Details: [EFFECTS.md § State initialisation](../EFFECTS.md#state-initialisation).

### Effects stored on the device

- **A player keeps up to 8 compiled effects on its own flash.** **Store on device**
  in the effect editor puts one there without running it. **Device settings →
  Stored effects** lists them, opens one (it plays, its uniforms appear as live
  controls, and the device resumes it on boot) or deletes one. New firmware
  feature `effect_store`.
- Shows that live on the fixture don't need the phone's library to come back.
  This is how demo effects get pre-installed on a fixture.
- Details: [effect-store.md](design/effect-store.md).

## October 2026

### Heavy effects no longer lock players off the network (1.12.4)

- **A player running a heavy effect stays reachable.** In 1.12.3 an effect that
  nearly filled its frame budget left the network task almost no CPU: new
  connections timed out, a rejoin never finished, and since the effect resumes
  at boot, a power cycle didn't help (only Bluetooth did). Rendering now always
  leaves the network at least 20% of the CPU, and a connecting client gets an
  equal share while it connects. Such an effect runs a little slower instead
  (e.g. 25 → 21 fps).
- **No more ghost sessions.** A client that gave up mid-connect could leave the
  device's single connection slot occupied for good. Quiet sessions are now
  probed and dead ones freed, as are half-closed page fetches.
- Details: [wifi-rejoin-policy.md](design/wifi-rejoin-policy.md#heavy-effects-1124-hotfix).

### Wi-Fi rejoin: the long-absence slow-down is opt-in

- `auto` now keeps its once-a-minute retries indefinitely; the 24 h → 15 min slow-down
  is off unless you set **Slow down after unseen for** (`decay_after_h`), and boards
  that never chose it turn it off on update
  ([details](design/wifi-rejoin-policy.md#decay-is-opt-in)).

### Place several fixtures in one room from one phone capture

- **Maps → ⋯ → Localize room…** films several already-mapped fixtures at once and
  solves where each one is relative to the others. All of them flash disjoint
  codes on a shared clock (new firmware feature `group_capture`), so a handheld
  phone works.
- **No bridge needed.** The app arms each fixture in turn and they keep flashing
  while you walk past. With a paired bridge it arms them all in one go.
- **Live 3D preview** while you film, then per-fixture accuracy (±cm), warnings
  (not enough shared views, a tilted or rescaled map, a strip filmed edge-on),
  and a nudge/rotate pad for manual fine-tuning. **Save poses** stores them on
  each device, so `led.room` effects and agents (`plot_fixture`, the room
  resource) see the room.
- Design, method and synthetic accuracy (median ~1.3 cm / 0.4° per fixture):
  [multi-fixture-localization.md](design/multi-fixture-localization.md).

### Wi-Fi rejoin policy, and Wi-Fi work never disturbs the LEDs

- **Rejoining doesn't touch the LED output.** Scanning, joining, a wrong
  passphrase, a missing network, DHCP retries and the address fallback are now
  invisible on the strip: on the logic analyzer, frame intervals stay within
  0.7 ms of steady for a light effect and within the effect's own jitter for a
  heavy one. The network now runs below the render task, PBKDF2 no longer
  shares the CPU with frames, and frames are paced on wall time. While an app
  session is open, the network shares the CPU with rendering as before, so
  30 fps video streams keep a ~20 ms latency.
- **Choose how a board rejoins.** `auto` (the default: quick retries backing
  off to once a minute; slowing further after a long absence is opt-in), `fixed`,
  `manual`, or `offline` for a unit deployed where it will never see its AP
  again: the radio stays off, the show plays, BLE and the console stay up for
  reconfiguration, and the credentials are kept. Set it from the device sheet,
  the agent, BLE, or the console (`WIFI MODE …`). An unconfirmed firmware update
  must be confirmed before going offline, and an update never rolls back just
  because the AP is gone. Details:
  [wifi-rejoin-policy.md](design/wifi-rejoin-policy.md).

### Calibrate IMU is hands-free

- **No Capture pose or Save buttons.** When the map registers in the viewfinder
  and the fixture and phone hold still for a moment, the pose is taken
  automatically and the screen prompts for the next one. It always takes three
  poses (normal, tilted ~45° to the side, tilted ~45° toward/away), then solves,
  writes the calibration to the fixture and reads it back to confirm.
- **A pose that repeats an earlier one is refused with guidance** ("tilt it
  further"). So is one where the camera and the sensor disagree on how far the
  fixture turned.
- **Never lost on a disconnect.** The solve stays pending on the phone, per
  device, until the fixture confirms it; every reconnection pushes it again.
- Fixes: the save was silently dropped when a sensor poll was in flight; the
  stored mapping pose blocked the first capture; a re-run carried every earlier
  pose, so the third pose had nowhere left to go; and the fixture's rest
  detector refused tilted poses on IMUs with a typical zero-g offset.
- Design: [sensor-core.md §7.3](design/sensor-core.md).

### Slow effects lag instead of being parked, and Wi-Fi rescans without a reboot

- **Slow effects lag instead of being parked.** An effect too heavy for the 25 fps
  floor (lower on long strips) or for a pinned framerate used to be stopped
  outright. Now it keeps playing as fast as the board can render it. The player
  reports it as `lagging`, with the rate it really achieves (`achieved_fps`). The
  app and the live screen mention it once, as a notice rather than an error. The
  render task's duty cycle stays bounded, so Wi-Fi, sensors and control stay
  responsive. `set_fps.no_abort` and `fps_state.aborted` are deprecated and
  ignored. Details: [perf-monitoring.md](design/perf-monitoring.md).
- **The board no longer reboots to rescan Wi-Fi.** When the saved network isn't
  visible (the router still starting after a power cut), the board rescans in
  the background while the effect keeps playing. This replaces the
  restart-on-backoff described under "Players stay on Wi-Fi across updates and
  power cuts" below.

### Effects stop recomputing what doesn't change (and the cost estimate is honest)

- **Automatic memoization.** `shade()` subexpressions that only depend on the LED's map position
  (`atan2(led.pos.x, led.pos.z)` for cylindrical mappings, `length(led.pos.xz)`, `hash(led.idx)`)
  are computed once per LED and then read from a per-LED cache in spare arena RAM. Per-frame
  values (`sin(time * speed)`, uniform math) are computed once per frame instead of once per LED.
  Output is bit-identical; no source changes needed. Effects that don't fit in the spare RAM just
  run as before.
- **The offline estimate now matches the device.** It used to stop counting at the first
  fixed-point or optimized opcode and priced the interpreter's per-op overhead at ~2 cycles
  (really ~69 on the C6). That's why an effect estimated at 3 ms ran at 132 ms. The default
  cost table is now fitted to the HITL benchmark bundle (4.5% rms).
- Design, cost table and numbers: [fx-memoization.md](design/fx-memoization.md).

### 1024 LEDs on each channel

- **The C6 player now drives up to 1024 LEDs per channel, 2048 in all** (was
  512 in total). Set each channel's count on the Hardware screen. The device
  refuses a channel past 1024. The board reports the per-channel cap
  (`hardware_config_state.board.max_leds_per_channel`), and the app's count
  field uses it.
- **LED memory is sized for the strip you configure, at boot.** A board pays
  for its own LEDs, not the cap. A 256 + 256 fixture now has _more_ free heap
  than before: 77 KB at the minimum, up from 67 KB. Raising the total past what
  the device booted with saves the counts and restarts it into the bigger size
  (`reboot_required` on the reply; the app says so and reconnects). The full
  1024 + 1024 leaves ~29 KB at the minimum, which is the max-config cost. A
  total the board's heap can't hold is refused.
- **Long strips run slower instead of stopping.** A WS2812 LED takes 28.8 µs to
  clock out, and the two channels go out in parallel, so the longest channel
  caps the frame rate: 60 fps at 512 LEDs, 40 at 768, 30 at 1024. The
  autoscaler never targets a rate the wire can't carry, and `fps_state.max_fps`
  reports that ceiling. Shading 2048 LEDs takes about 50 ms even for a simple
  effect, so the full cap runs at about 20 fps. The abort floor now scales with
  the strip: 25 fps up to 512 LEDs, then 10 fps at 1024 and 5 fps at 2048. A
  heavy effect on a big fixture now steps down rather than being parked. See
  [EFFECTS.md → Long strips](../EFFECTS.md#long-strips-what-sets-the-frame-rate).
- The per-LED caches were packed (50 → 31 B per LED): topology 20 → 10 B,
  positions stored at 16-bit-mantissa precision (0.08 mm at 5 m), and the
  multi-fixture room position computed per frame instead of cached. Details:
  [ram-budget.md → LED capacity](design/ram-budget.md#led-capacity-1024-per-channel).
- Effects' per-LED `buffer` arrays are now sized for the strip you have, not the
  cap. A wide buffer on 2048 LEDs can outgrow the 24 KB effect arena; declare it
  `: fixed8`.

### Show Mode: browse effects with a knob; Midi Fighter Twister setup from Splanc

- **The effects list scrolls on its own.** In Show Mode the list is a nested scroll area:
  swiping, the wheel or the keyboard (↑/↓, Page Up/Down, Home/End, Enter, A/B) moves it without
  moving the page, and the highlight stays in view.
- **Browse with an encoder, load with its push.** Each deck gets a MIDI-mappable **browse**
  encoder and **load** button. Load either **cues** the highlighted effect onto the deck or
  **takes** it (loads and crossfades to that deck); pick which in the MIDI map.
- **Relative encoders scroll forever.** Mappings store an encoder mode: absolute (default),
  binary offset (3F/41, the Twister's "ENC 3FH/41H"), two's complement (7F/01) or signed bit.
  MIDI learn detects the mode from the values the knob sends. A faster turn moves further.
- **Set up Midi Fighter Twister** (MIDI map, or Settings ▸ MIDI) switches the encoders you pick
  to relative mode over SysEx. It reads the Twister's settings, shows what will change, writes only
  those fields, reads them back to check, and maps the encoders. It needs Chrome or Edge on a
  computer or Android; iOS has no Web MIDI. Not yet tested on a real Twister.
- Guide: [Show Mode & the mixing deck](user-guide.md#show-mode--the-mixing-deck).

### Copy a fixture's map onto a new phone

- **The Maps tab shows the map on the connected device.** A card at the top
  shows its LED count, mapped vs interpolated LEDs, and whether this phone
  already has it. On a fresh install, **Save to this phone** copies the map
  into the library, and **Preview** opens it without saving. Only a small
  header is read on each visit. A large map is downloaded when you save or
  preview it.
- **Calibrate IMU without mapping again.** The card and the device's detail
  sheet offer **Calibrate IMU** when the device's motion sensor is running.
  If the map isn't on this phone yet, it is copied first.
- **Supplement works on every map.** A map copied from a device or imported
  has positions but no raw capture data. A supplemental scan now aligns to
  those stored positions and averages with them, using a cautious accuracy of
  ¼ LED pitch for the stored positions. Before, the button was hidden for these
  maps. Maps that kept their capture data still get the joint re-solve. The
  debug **Bundle** tile is now greyed out with the reason, not hidden.
- Not yet through **Live via bridge**: the bridge doesn't forward the stored
  map, so connect to the fixture directly to copy it.

### A quickstart guide

- **New: [the Splanc quickstart](quickstart.md)**. Wiring, flashing, Wi-Fi,
  mapping, effects and AI agents, one short section each, from a bare ESP32-C6
  to animated lights.

### The motion sensor knows which way the map is

- **Mapping now calibrates the IMU's tilt for free**: the map is gravity-levelled
  and the fixture stands still while it's captured, so the sensor's settled
  "up" is pinned to the map's +Y as soon as the map is stored; effects tilt the
  right way at once. Heading needs a second, re-oriented pose (the guided
  "Calibrate IMU" screen is next); the solver and device side are in
  ([sensor-core.md §7](design/sensor-core.md)).
- **Fixtures remember how they were mapped**: diffuse mode, LED stride, code
  timing and brightness are stored on the device with the map, and a later
  supplemental or calibration capture reuses them instead of re-probing.

### Sensor drivers an agent can write

- **Any I2C sensor, no firmware release.** Agents scan the player's sensor bus
  (`scan_i2c`), write a small driver in the effect language (`void poll()` +
  `export`s, `i2c_read*` / `i2c_write`), and load it live (`deploy_driver`); every
  export drives the effect uniform of the same name. Supersedes PR #96; the
  native-vs-VM MPU-6050 A/B and when to use which: [sensor-core.md §8](design/sensor-core.md).

### Fixtures that feel motion: the sensor core

- **Wire an MPU-6050 and the player finds it.** At boot the C6 player probes
  its I2C pins (SDA 6 / SCL 7, INT 21 by default) for an MPU-6050-family IMU,
  fuses it on the device (orientation, gravity, linear acceleration, shake and
  tap), and costs nothing when none is fitted.
- **Effects react by name.** Declare `uniform vec3 imu_gravity`, `imu_quat`,
  `imu_shake`, `imu_tap`, ... and the firmware drives them every frame; without
  a sensor they stay ordinary knobs. Try `agent/skill/examples/imu_tilt.fx`.
- **Agents can read and calibrate it** (`read_sensors`, `calibrate_sensors`).
  Design: [sensor-core.md](design/sensor-core.md) (#315).

### Live VJ through your bridge: every fixture from one phone

- **⋯ → Live via bridge** in the app pairs with your Splanc bridge (the code on its screen,
  like an agent) and drives **all** its fixtures at once: pick fixtures or rooms, cue effects on
  decks A/B, crossfade, brightness, the effect's sliders and keypoint pads. A fixture takes one
  connection at a time; the bridge holds them all, so phones and agents can share it.
- **From anywhere** through the relay, or **directly** on the bridge's network (lower latency:
  ~1–2 ms to the bridge instead of a relay round trip); the status pill says which.
- **Show Mode lock** keeps agents (including `crossfade_to`) and other phones off the fixtures you're
  performing on.
- Design, numbers and free-tier costs: [live-vj-relay.md](design/live-vj-relay.md).

### The bridge follows players that come back on a new IP

- **Players are tracked by device id, not by address.** Players that pick a new
  Wi-Fi MAC on every boot get a new IP each time. A bridge that keeps running
  now finds such a player again by itself, through mDNS or a LAN sweep for its
  manifest, and moves it to the new address. You don't need to call
  `add_player`. If you call `add_player` with a known player's new address, that
  player is updated, and its stale old address is dropped. A different
  certificate under a known id is reported as TLS CHANGED.
- **Dead sessions are noticed.** Every player session has a heartbeat. A player
  that vanished fails the call within seconds, with the reason, instead of hanging.
  `list_players` shows each session's state and when the player was last heard.
- **Errors name the cause.** Tool calls the relay or bridge can't complete come
  back as tool errors with the reason (bridge disconnected, offline, timed out,
  `ECONNREFUSED`, a stale PERMANENT ARP entry on the bridge…). Before, MCP clients
  showed only "MCP tool call failed".

### Agents crossfade between effects, and look at your fixtures in 3D

- **`crossfade_to`** fades from the running effect to a new one (its source, or an effects-library
  entry by `library_id`) instead of cutting. The bridge
  loads the new effect onto the player's idle FX deck (the second deck Show Mode uses), then
  glides the crossfade over the seconds you ask for, with a choice of curve (`ease` by default)
  and RGB or HSV blending. With several players or a room, every player fades on one clock, and
  the effects share one time base, so the room changes together.
- **Rollback keeps working.** The effect you faded away from stays loaded on its deck, even
  one the app put there, so `rollback_effect` fades straight back to it (call it again to swap
  forward). `list_decks` shows what is on decks A and B, where the crossfade sits, and which
  deck is live. Uniform and keypoint tools follow the live deck.
- **Deck B is runtime-only**: if a crossfade ends on it, a reboot brings back deck A's effect.
  `deploy_effect` still makes an effect permanent. Both effects render while the fade runs, and
  they share the 24 KB buffer arena, so a too-large pair is refused with that explanation.
- **`plot_fixture`** returns a PNG of a fixture's LED map from the front, side, top and an
  isometric view. It shows metres with +Y up, axes, the bounding box, the wiring order, LED index
  hints and a scale bar. Mapped LEDs are dots and interpolated ones are rings. You can colour the
  LEDs by index, solve confidence, segment, channel or one frame of an effect. A room plots every
  fixture at its pose in one scene. The numbers (mapped vs interpolated, bounds) come with it.
  The image is drawn in plain TypeScript, so it works on the Pi bridge, and stays small enough
  for the cloud relay. The CLI has `crossfade-to`, `list-decks` and `plot-fixture --out <dir>`.

### An effects library that grows with every scene

- **Agents look before they write.** Each installation now keeps a private
  library of effects that worked before: what each looks like, its tags and its
  knobs. Asked for a new scene or mood, the agent searches it first
  (`search_effects`), deploys a match in one call (`deploy_effect {library_id}`)
  or copies and adapts a close one (`duplicate_effect`), and only writes a new
  effect when nothing fits.
- **It fills itself.** Every successful deploy is kept, with its description,
  tags and measured frame cost; the agent is asked to describe any it deployed
  without one. New libraries start with Splanc's example effects.
- **Served by the cloud relay**, so it's fast and still browsable while the
  bridge is off. Without the relay (a local agent over stdio or the CLI) the same
  tools keep it in a file in the agent's state dir. Nothing is shared between
  users. Design: [cloud-relay.md § Effects library](design/cloud-relay.md#effects-library);
  how to use it: [cloud-agent.md](guides/cloud-agent.md#effects-library).

### A good live preview no longer ends in an empty map

Some captures showed the fixture correctly in the live preview, then the final
solve came back degenerate. The cause: the final solve started over from
scratch, and on gentle or decode-swapped captures its first scale estimate can
come out negative. That flips the whole scene behind the camera, and the
optimizer can't recover. Each preview solve rolled its own sign, so the preview
could look right while the final didn't. Analysis and fix:
[mapping-solve-paths.md](design/mapping-solve-paths.md).

- **The solver rejects an implausible starting scale** and starts from an
  arm's-length guess instead. The optimizer and the motion data then find the
  real size.
- **The final solve also starts from the best live-preview solve** and keeps
  whichever start solves better.
- **If the final is still degenerate** (it failed, has far fewer LEDs, or
  collapsed) while the preview wasn't, the app keeps the preview's map and adds
  a warning that says why.

### Debug mode logs failed mapping runs

- **Turn on Settings ▸ Behavior ▸ Developer ▸ Enable Debug Settings**, and
  every mapping run that fails, comes out degenerate, or disagrees with its
  preview saves a capture bundle on the phone. **Keep successful runs too**
  saves the rest as well.
- **A bundle holds everything needed to replay the run's solves exactly**:
  detections, motion data, capture settings, the fixture's firmware version,
  the preview and final solves with their diagnostics, and the app and solver
  builds.
- **Export or share bundles** from **Settings ▸ Debugging ▸ Mapping capture
  bundles**, as one `.splanc-capture.json` file. A saved map's **Bundle** tile
  (in debug mode) rebuilds one from a map you already captured.
- **Developers replay a bundle** bit-for-bit through the wasm build with
  `bazel run //solver:replay_bundle -- FILE`, or natively with per-stage
  traces with `solver_cli --replay FILE`. See the
  [user guide](user-guide.md#debug-mode--capture-bundles).

### Splanc works as a ChatGPT plugin

- **Add `https://splanc.pages.dev/mcp`** in ChatGPT as a custom MCP server with OAuth, sign in
  with your bridge's pairing code, and ChatGPT drives your lights. Steps:
  [cloud-agent.md](guides/cloud-agent.md#chatgpt).
- **Every agent tool says what it does**: read-only tools (listing, previews, compiling) run
  without a confirmation prompt in ChatGPT; tools that change the lights ask first, and deleting
  or overwriting your saved things is flagged as destructive. The server also gives agents a
  short "how to use Splanc" note.
- **The relay** advertises `offline_access`, so ChatGPT keeps its sign-in, accepts ChatGPT's
  client metadata document, and ignores scopes it doesn't use (like `openid`) instead of failing.

### Show the Wi-Fi password while you type it

- **An eye button** at the right end of the Wi-Fi password field in the
  add-device sheet shows the password in cleartext, and taps back to hidden.
  It starts hidden, keeps the keyboard open and the cursor where it was, and
  picking a saved network keeps your choice. Phone keyboards no longer
  autocorrect or capitalize the field, and password managers leave it alone.
- **The same button** is on the API key fields in AI settings and on the Splanc
  Bridge Flasher's Wi-Fi password (which had a text "Show" button).

### Players keep one address

Netstack players picked a random Wi-Fi MAC (02:0c:6a:…) every boot, so the router
handed them a new IP after every reboot and the bridge kept dialling the old one.
They now use the chip's factory MAC, so the lease (and any DHCP reservation) stays
put, and a re-join first clears any stale association the AP still holds. mDNS
re-announces on every new lease and after a DHCP renewal; the TXT record carries
the device id. HITL gate: `//pi/hitl/harness:stable_identity`.

### Players stay on Wi-Fi across updates and power cuts

Netstack players kept their Wi-Fi name and password in RAM only, so every reboot
(a power cut, a reset, a firmware update over USB) brought the board back
unprovisioned, and it had to be put back on the network. Now the credentials are
saved to NVS once the board has actually joined with them (a mistyped password is
never saved), and the board rejoins on its own at boot. Re-provisioning the
network a board is already on keeps the link instead of restarting the join. If
the saved network wasn't visible at boot (the router still starting after a power
cut), the board restarts to rescan on a capped backoff. Design notes:
`firmware/player_app/wifi_creds.h`; HITL gate `//pi/hitl/harness:upgrade_keeps_wifi`.

- **One last re-provision.** A board running a release before this fix has no
  saved credentials to keep, so the update that installs this firmware still needs
  one provision; every update after that keeps them.
- **Factory reset** (a full flash erase) still clears them.

### Every player has its own TLS certificate

Netstack firmware used to serve one shared certificate, and its private key was in
the open-source tree, so any device could be impersonated. Now each player
generates its own EC P-256 key and self-signed certificate on first boot. It keeps
them in littlefs (power-loss-safe) for life: there's no IP in the cert, so DHCP
changes don't rotate it. Only a factory reset (flash erase) makes a new one.
Design, the vendor build's re-issue races it avoids, and the measured cost:
[per-device-cert.md](design/per-device-cert.md).

- **Never serves without a cert.** Generation runs in `setup()` before WiFi
  comes up, and `:443` opens only once the identity is installed. Until then mDNS
  advertises `tls=generating` and the new `get_tls_info` (over BLE too) reports
  `generating`.
- **Trust on first use.**
  - The agent bridge pins each player's certificate by id in `hub.json`. A
    changed certificate is refused (`tls: CHANGED`) until `trust_player`.
  - The app remembers each device's certificate and warns in the device sheet,
    with an "I reset it — trust the new certificate" action.
- **Upgrades are quiet.** A device moving off the old shared certificate is
  re-pinned without a warning.
- **The manifest's `tls` block** now carries `state` and `persisted`.

### Export a map to TouchDesigner or Chromatik

- **Export map** in the mapping workspace downloads the fixture's LED positions,
  one entry per LED in output order. Two formats:

  - a **CSV** laid out as a TouchDesigner Points DAT
    (`index,P(0),P(1),P(2),mapped,confidence,channel,channel_index,segment,arclength`,
    metres, +Y up). Load it in a Table DAT and feed a DAT to SOP, no editing.
  - a **Chromatik `.lxf`** fixture (`points` components per channel, with a
    `Scale` parameter that defaults to centimetres).

  Unmapped LEDs keep their index with `mapped=0` and an interpolated position.
  A Z-up option covers Blender-style tools. On iOS the file goes through the
  share sheet ("Save to Files"). Agents get the same files from the bridge's
  `export_map` tool / `splanc-agent export-map`. See
  [the user guide](user-guide.md#exporting-a-map-to-other-software).

### Splanc bridge SD image + Splanc Bridge Flasher (no terminal)

- **Splanc Bridge Flasher** (macOS, Windows, Linux): a desktop app that writes
  a Splanc bridge microSD card. Pick the Pi model, type the Wi-Fi name and
  password (plus the Wi-Fi country and, optionally, a name for the Pi), pick
  the card. It downloads the newest image, checks its sha256, writes the card,
  reads it back to check every byte, and puts the Wi-Fi settings on it. Boot
  the Pi and the pairing code is on its HDMI screen or OLED HAT. Only removable
  disks are ever offered. Guide:
  [Set up a Splanc bridge on a Raspberry Pi](pi-bridge.md).
- **Splanc bridge SD image** for the Pi 5, Pi 4, Pi 3 and Zero 2 W: a small
  NixOS system that runs the bridge and the screens from power-on, with no
  login. It applies the flasher's settings at boot (and moves the Wi-Fi
  password off the card), and updates the Splanc agent by itself
  (sha256-checked, from splanc.io/agent/latest.json).
- **Own release track:** `pi-bridge-v*` releases carry the images
  (`splanc-bridge-<board>-<ver>.img.zst` + `.sha256`) and the flasher
  installers, built by `.github/workflows/pi-bridge-image.yml`, separate from
  `firmware-v*` and `app-v*`. Details:
  [pi/bridge/README.md](../pi/bridge/README.md).
- The `curl … | sudo sh` installer below stays, for Raspberry Pi OS installs you
  manage yourself.

### A Raspberry Pi as a Splanc bridge

- **One-command Pi bridge appliance:** flash Raspberry Pi OS Lite with Imager
  (Wi-Fi and SSH preset), boot, then run
  `curl -fsSL https://splanc.io/bridge/install.sh | sudo sh`. The Pi runs the
  Splanc cloud bridge headless and starts it on every boot. It updates itself
  daily, checking each release's sha256. Guide:
  [Set up a Splanc bridge on a Raspberry Pi](pi-bridge.md).
- **Status screens:** a full-screen HDMI page (no desktop needed) shows the
  pairing code, a QR code, the fixtures, the clients and the network. A Waveshare
  1.3" OLED HAT shows pages of the same information. Its keys work as follows:
  KEY1 gets a new code, KEY2 identifies fixtures, and holding KEY3 then
  confirming revokes all clients. The joystick pages through the screens.
- **Built in:** the installer and display service live in `pi/bridge/` and ship
  inside the agent bundle (`pi-bridge/`, plus `site/bridge/install.sh`). Details:
  [pi/bridge/README.md](../pi/bridge/README.md).

### AI agents can drive Splanc ("Use splanc.io to set the mood of the room")

- **Agent bridge + bundle** (#274): `agent/` is an MCP server (stdio) and a
  one-shot CLI over the same tools. It is shipped as `splanc-agent-<ver>.tgz` on
  every `firmware-v*` release, along with the matching compiler and simulator
  wasm, the protocol schema and an agent skill. See
  [`agent/README.md`](../agent/README.md).
- **Multi-fixture hub** (#278): one bridge drives every player on the LAN. It
  covers:

  - mDNS browsing, remembered players and a bounded /24 manifest sweep;
  - one socket per player, with parallel fan-out and per-player results;
  - rooms, fixture poses and a shared time base;
  - per-firmware toolchains fetched from each player's own bundle.

  Design: [agent-multi-fixture.md](design/agent-multi-fixture.md).

- **Device discovery** (#276): `GET /.well-known/splanc.json` (identity,
  firmware, protocol features, `.fxb` format, TLS cert pin, agent bundle), an mDNS
  `_splanc._tcp` responder on the netstack, plus these protocol additions:
  - `Welcome.features` and `fxb_format`;
  - `set_uniforms.commit` (apply a uniform live without persisting it);
  - `list_effects`;
  - a complete `get_effect_uniforms`.
- **Uniform docs:** `doc`, `min`, `max` and `unit` are now in the effect
  manifest (from the uniform's source comment).
- **Room frame and shared time** (#280): `set_fixture_pose` / `set_time_base`,
  the `led.room` / `room.min` / `room.max` effect builtins, and a HITL test that
  measures inter-fixture skew against a 20 ms target. See
  [EFFECTS.md](../EFFECTS.md).
- **splanc.io entry point:** splanc.io serves `/AGENTS.md`, `/llms.txt`,
  `/.well-known/mcp/server.json` and the newest bundle at
  `/agent/splanc-agent.tgz`. The one-liners are:

  ```sh
  claude mcp add splanc -- npx -y https://splanc.io/agent/splanc-agent.tgz
  npx -y https://splanc.io/agent/splanc-agent.tgz list-players
  ```

- **Keypoint tools for agents** (#286): `list_keypoints`, `save_keypoint`,
  `recall_keypoint`, `blend_keypoints` and `delete_keypoint`, plus each
  player's keypoints in `splanc://effect/active`. The skill maps "save the look
  as a keypoint" and "morph between moods" onto them. They are gated on the
  `keypoints` feature (see below).

### Saved looks: uniform keypoints, two decks and a crossfade

Supersedes #82 (FUG-110). Design:
[uniform-keypoints.md](design/uniform-keypoints.md).

- **Keypoints** (#285): a keypoint is a named set of uniform values for one
  effect, a known-good position in its parameter space ("dawn", "storm"). They
  are stored on the device in littlefs (power-loss-safe, at most 16 per
  effect), so the app, Show Mode and agents all see the same set. Values are
  stored by uniform name, and a keypoint saved against an older build of the
  effect is flagged `stale`.
- **Morphing on the device:** recall a keypoint over N seconds, or blend up to
  four with weights. The device eases the uniforms itself, once per frame, using
  each uniform's manifest rule (sliders interpolate and clamp to `min`/`max`,
  colours blend in linear RGB or HSV, toggles and dropdowns take the nearest
  source). A live blend never writes flash; saving the blended look is explicit.
- **Two decks + crossfade:** the player runs deck A and deck B at once and
  crossfades their per-LED output (linear RGB or HSV). Deck B shares one memory
  region with the video-texture delta buffer, so **loading deck B ends a video
  stream** on that player. Deck B is interpreted (no JIT) and is not restored
  after a reboot.
- **In the app:** the effect editor and each Show Mode deck (`/show`, from the
  Effects ⋯ menu) carry a keypoint strip: tap a pad to recall it, "＋ Save" to
  store the live uniforms, a morph fader to slide between two pads, long-press
  or right-click to delete. Show Mode's MIDI layer can map the crossfade, blend
  mode, per-deck play/pause and cue, each deck's keypoint morph fader, and
  next / previous / save keypoint.
- **Wire:** `set_crossfade` = 39 and the keypoint arms 40–44 (replies
  `keypoint_list` = 22, `keypoint` = 23), a `deck` field on the effect messages,
  and the `decks`, `crossfade` and `keypoints` features. The full table is in
  [uniform-keypoints.md](design/uniform-keypoints.md#wire-ledmapperv1-additive).
- **Cost:** +6.5 KB of static RAM, and the per-LED shade entry pinned back in
  IRAM (`.iram0.text` 97,512 → 99,704 B). With both decks and a wss session the
  `fx_keypoints` HITL run measured a 72.7 KB minimum free heap. The `sweep16`
  fx_bench golden was re-baselined (42,589 → 50,259 cycles) on evidence that the
  remaining gap is flash-cache layout, not added work; the evidence is on #285.

### Effect authoring: measure on the fixture, not just in the model

- **`measure_on_device`** (#292): the editor's and Acid Mode's AI chat can run
  the current script on the connected fixture with full perf reporting and read
  a few seconds of the device's perf stream (mean / p95 / max frame time, the
  update / shade / show split, budget fraction), next to the offline
  `estimate_performance`. The agent iterates offline and confirms on the device
  before calling a performance goal met; when they disagree it optimizes
  against the measurement. The tool is offered only while a fixture with the
  `perf` feature is connected, and never in the website demo.
- **The hub gained the same pair:** `estimate_effect` (offline, touches nothing)
  and `measure_effect` (windowed on-device stream, now in milliseconds).

### The C6 player's memory, from 1.6 KiB to ~87 KiB of worst-case headroom

Measured on the `ram_audit` HITL worst case (BLE provisioning → first wss
handshake → 512-LED map and texture effect → loaded handshakes). Detail in
[ram-budget.md](design/ram-budget.md).

- **Zero-copy envelopes** (#262): the board-capabilities reply is spliced in
  encoded form, so the firmware `ServerMessage` shrank from 4,104 B to 656 B.
  Requests dispatch in place, and task stacks are sized from a static bound
  (loopTask 48 → 20 KiB).
- **pbview** (#265): zero-copy `no_std` protobuf views (`oss/pbview`), so the
  firmware decodes every request straight from the RX frame.
- **Vendor Wi-Fi residue freed and dead SDK code moved out of IRAM** (#266):
  - ~20 KB of vendor heap freed (no lwIP task, the event loop deleted after the
    scan, no NVS mirror);
  - an `@embedded` `sections.ld` override moves cold vendor code to flash
    (`.iram0.text` 114,910 → 97,512 B).
- **Zero-copy TX** (#267): each outbound frame is built once, in place
  (loopTask 20 → 14 KiB).
- **Native pulse/flood playback removed:** every show is an FX-engine effect.
  `set_playback` accepts only `"off"`, and the render stack went from 8 to
  5 KiB. `firmware/pulse` remains for the web simulator only.
- **Static stack-bound CI gate** (#270): `//tools/stack_bound` over the shipped
  ELF's call graph fails the build when a task's bound, plus margin, outgrows its
  stack.
- **Post-boot heap census** (#271): every allocation after `setup()` is
  attributed to its call site and read over JTAG. See
  [heap-census.md](design/heap-census.md).
- **TLS region** (#272): mbedTLS allocates from its own fixed slots and private
  region, off the shared heap.
- **Unbuffered littlefs** (#273): removes a 4 KB stdio buffer per file open.
- **Exact-size topology decode** (#291): a topology upload is decoded in two
  passes (count, then fill exactly), with every polyline in one shared vertex
  array, and the topology arena grew from 8 to 12 KB. A scan needs
  16·J + 24·S + 12·V bytes for J junctions, S segments and V vertices: a
  462-LED scan with 27 / 51 / 206 now takes 4,128 B (it overflowed 8 KB before),
  leaving room for ~880 vertices at that junction and segment count. Beyond
  that the upload fails with `map_too_large`.
- **Memory regions and the mode model** (#263, #269): `firmware/region` (pools,
  slabs, mode unions) and `firmware/sysmode`, a reachability-checked model of
  the device's memory modes, which the firmware now tracks (log-only). See
  [memory-regions.md](design/memory-regions.md).
- **Kani under Bazel** (#264): the region proofs run as hermetic
  `rust_kani_test` targets. See [kani-bazel.md](design/kani-bazel.md).
- **PR-38**: BLE and wss coexist. Making the radios mutually exclusive is not an
  allowed memory lever.

### Tooling, HITL and releases

- **The netstack answers `ping`** (#302): ICMP echo requests to the player's own
  IP get a reply, rate-limited to 10/s (burst 5) so a flood can't starve the
  LEDs or TLS. Broadcast/multicast pings and fragments are ignored; up to 1472
  data bytes (one 1500-byte MTU packet) are echoed.
- **`ram_audit --hang`** (#270): catches a hard hang over JTAG before the
  watchdog erases it. RAM dumps are armed only after provisioning, because a
  ~46 s halt during the Wi-Fi join resets the board.
- **Android flashing** (#268): the USB-JTAG connect resets and reopens the
  port, and the C6 flash-ID probe is fixed.
- **splanc.io/app follows app releases** (#277): every `app-v*` tag now
  publishes `splanc-webapp-<ver>.tar.gz`, and splanc.io stages the newest one.
- **Fleet dashboards** (#279): the Android bench (amd-rig) and the iPhone bench
  (mac-mini) push metrics to Grafana, and the dashboard sync warns loudly
  instead of skipping silently.
- **Release stamps the agent bundle** (#293): `release.yaml` passes the
  bundle's URL and sha256 into the firmware build, so a released device's
  `/.well-known/splanc.json` names its bundle with a hash.
- **`ffi_test` is one `#[test]` again** (#294): the FFI state is
  process-global, and a second test raced it on the harness's threads.
- **Docs:** [the Splanc manifesto](manifesto.md), on why the system is built
  the way it is.
