# Changelog – EufyNest

[![Buy me a coffee at ko-fi.com](https://storage.ko-fi.com/cdn/kofi3.png?v=6)](https://ko-fi.com/clahen86)

Like it? A coffee helps me keep making it – thank you! ☕

Newest first. Each version lists what changed since the one before.

## 0.34.0 – 2027-01-02
- Clearest face: each person gets the clearest picture of their face, not simply the largest. People who come one after another each get their own
- Coloured frames: the picture where everyone is seen best is used, also from another camera, and the frames leave room for hair and hoods
- Poor faces (the back of a head, for example) are hidden when the visit has a clear one
- Fix: someone who goes out and comes back in on the same visit is set to home. They could stay "away" before
- Fix: a face could disappear from a visit when a larger picture of it was found
- Reading a clip takes a little longer, as more pictures are tried. The first name still comes before the rest

## 0.33.2 – 2027-01-01
- Fix: a person only in an ignored area (the neighbour behind the fence) no longer sends a notification. If it can't be seen in time where the person is, the notification comes as before and disappears again when it was only there
- In an ignored area it is the person's feet that count: someone on your side of the fence is always seen, also when their body covers the neighbour's garden
- Fix: someone who is away and is surely recognised at the door later is set to home, also when the direction wasn't clear

## 0.33.1 – 2027-01-01
- The app feels quicker: it now fetches only the walks it shows (those that crossed a line), so each refresh is about half the size

## 0.33.0 – 2027-01-01
- Parked cars no longer show on visits: a car that someone walks in front of stays one car, a box that stands still counts as parked, pan-tilt cameras take their own turning into account, and parked spots are kept across restarts (a spot used on 3+ days is remembered for 14 days). A car crossing a car line always shows
- Ignore areas: draw areas on a camera's picture where nothing counts (a road, a tree in the wind). EufyNest can suggest areas too, used only after a tap
- "That was wrong" right in the notification: "Not {name}", "The car stood still", "Not an animal" and "Wrong" on line alerts - the notification then says "Fixed ✓"
- Voice (off by default, doorbells only): a voice heard at the door can make a "maybe" sure. It never names anyone alone and never goes against a face. No sound is ever stored - only a voice print, deletable per person
- Night patrol (off by default, pan-tilt cameras): at night the camera turns through chosen positions, looks, and always returns home. It only tells about an unknown person or a car missing from its usual spot. Skips rounds on low battery or while recording

## 0.32.0 – 2026-12-31
- Faces found on a visit are now kept across restarts and updates - before, every restart forgot them, so older visits showed no face and couldn't be named or corrected. 200 visits are kept instead of 50
- When a visit is split in two, each face follows the part it was seen in
- Stricter learning: a face is only learnt when eyes, nose and mouth sit where a face's would - no more backs of heads

## 0.31.0 – 2026-12-31
- People are split into "Lives here" and "Guests". Move someone with one tap; everyone starts as living here, and a new name asks which
- Guests show as "Visit from X" on visits and "(guest)" in notifications, and they never get a home/away tracker. Moving someone to guests removes their tracker; moving them back brings it back
- Boundary editor: points can be dragged even after resting the finger on them first - before, a short hold deleted the point or stopped the drag. A point is now removed with its ×

## 0.30.0 – 2026-12-31
- Boundaries 2.0: several lines per camera, each with its own kind and on/off switch. Your existing line becomes a Home/away line by itself
- Five kinds: Home/away (as before), Alert (a notification with a picture when someone crosses, optionally only at night), Kids (a notification only when chosen people walk out), Car (a car crossing out or in counts as "drove off" / "came home") and Count (a sensor with today's crossings in and out)
- New full-screen editor: the picture edge to edge, crossings shown as dots (tap one to see who and when), "17 of 17 walks out" at the top, and Suggest, Play the week, More and Save at the bottom
- Play the week: the last 7 days' walks run across the picture in about 10 seconds, flashing with a name when they cross. Move the line while it plays to see who it catches
- Automatic, all switchable: a one-time suggestion of your driveway line ("Use it" / "No thanks"), an optional weekly check of whether a line still catches the walks, and pan-tilt cameras detected by themselves
- Everything lives in Settings → Boundaries. Without any lines EufyNest works as before

## 0.29.1 – 2026-12-31
- "Suggest line": EufyNest finds a good boundary line from your last 7 days' walks, including which side is out. A new line starts from the suggestion
- While drawing you see how many walks out the line catches, with a warning if no feet reach it, it is too close to the door, or it misses most walks
- New look: the out side is tinted orange and the home side green, tap a side to flip them; one glowing line with marks drifting outwards; a magnifier while you drag a point
- Easier to find: a "Home/away" section in Settings with every camera's line and role, a Boundary button on each camera, and a one-time tip when no camera has a line

## 0.29.0 – 2026-12-31
- New: Boundary line ("Grænse"). On a camera you can draw a line where people leave, e.g. at the end of the driveway. With a line, someone is only set away once their feet cross it outwards - stepping out of the door or going into the garden no longer sets anyone away. Crossing it inwards sets them home
- Drawing the line: big handles, tap the line for a bend, hold a point to remove it, tap the arrow to flip which side is out. The last 7 days' walks near the line are shown faintly (green in, orange out) with a live count, so you can see the line is in the right place
- Pan-tilt cameras: draw the line in the home position and the line follows when the camera turns. If it can't be placed, the old rules decide
- The visit shows "X crossed the boundary - away at HH.MM", and each person's tracker says why they are home or away (reason, crossed)
- Without a line everything works as before

## 0.28.1 – 2026-12-30
- 0.28.0 was never released: its ARM image didn't build. Same content, now built for both: on ARM the real engine is used when it runs, else the browser engine as before

## 0.28.0 – 2026-12-30
- Recognition runs on a real engine instead of the browser one: every model is 2–7× faster, so a clip is read in a few seconds and names come sooner
- Normal and Høj use a stronger detector (YOLOX-tiny) on x64: more people found, also half hidden or far away, and more animals and cars; Let and ARM keep the light one
- If the real engine can't start, the add-on falls back to the browser engine by itself and says so in the log

## 0.27.0 – 2026-12-30
- People the detector is unsure of (back turned, a hat, half hidden) count when they move over three frames
- A person missing from a single frame no longer splits into several people
- A second box inside a person no longer counts as one more
- Clothes aren't compared across the camera's switch to its night picture; Høj uses the stronger body print in a clip
- The clip's last moment is read too
- Your own animal is looked for more often: moving things beside people and at their feet are checked against it, also without Eufy's "pet"
- A parked car on a turning camera is left out of the visit; a car followed away by the camera counts as driven off
- A car's colour comes from its plate's registration; none is given in the night picture
- Faces from the side, with a hat or at night are learnt as extra pictures when you name the visit yourself – on their own they only give "maybe"
- When you correct a name, the earlier guess and where it came from are kept, to see what gets it wrong (/api/corrections)

## 0.26.4 – 2026-12-30
- A loose box seen in just one frame no longer gives a second frame or counts as an extra person

## 0.26.3 – 2026-12-30
- A doubtful dog or cat next to people is kept only when it looks like one of your own animals (a person was taken for a dog)
- Out and back: someone who walks out and comes back in the same visit stays home – the one coming back is matched by their clothes, and when it can't tell, nothing changes

## 0.26.2
- A person is no longer taken for a large animal (a "horse") when the two overlap
- A person's reflection in a parked car's window is no longer counted as a person
- A visit is split after more than a minute with nothing seen, so someone leaving isn't merged into an earlier visit

## 0.26.1 – 2026-12-30
- "Use for HA's people" works again on newer Home Assistant (2026.12): the people now follow camera and phone together. Before, it did nothing without saying so

## 0.26.0 – 2026-12-30
- The name is in the notification sooner, and updates to it no longer ring on iPhone
- Faces: all pictures of a person in a clip vote together, and "Not X?" is remembered so the same mistake isn't made again
- Each camera learns its own face threshold from your corrections, and its own idea of how tall people look
- Learns from Eufy's names up to 4 times a day when the face is clear
- Night: dark pictures are brightened before faces, plates and animals are read
- Pets: when Eufy says pet, it looks again by people's feet for a dog on a lead
- Plates: every car in the picture is tried, not just the biggest; a camera switching view no longer makes a parked car "drive", and the plate picture is no longer stretched

## 0.25.4 – 2026-12-29
- People who come one after another in the same visit are all counted – a recognised face is no longer pushed out when you name the others by hand
- Home/away: naming an older visit after a newer one no longer undoes it – someone who went out and came back stayed "away"
- A visit is split in two when someone went in at the door and new people come more than 25 seconds later – one coming home and a car arriving just after are no longer one long visit

## 0.25.3 – 2026-12-29
- The whole clip is now read for people, not just its first 8 seconds – someone walking in behind the first person is no longer missed. Let spreads its frames over the clip (no extra work), Normal and High read 2 frames a second

## 0.25.2 – 2026-12-29
- Safer faces: only a clear face gives a sure name or is learnt – door frames, walls and backs of heads no longer count
- Faces are learnt from the full picture and kept sharper
- A name is sure only when the person's two best pictures agree, and copies of one picture count once
- If the body clearly says someone else, the face's name becomes "maybe"
- Animals get their own coloured frame, and any frame can be named as a person or an animal – the dog is no longer an unknown person
- Fewer dogs are taken for people
- The log now says when the body recognition runs, learns, and who it points at

## 0.25.1 – 2026-12-29
- Correcting a name on a visit also takes back the home/away it gave the wrong person
- The face thresholds under Advanced are number boxes again (they didn't show)

## 0.25.0 – 2026-12-29
- Who is home: each person gets their own direction (one coming in while another goes out), walking out of the picture no longer counts as leaving
- Home/away now combines the cameras and the phone – the newest wins, so a phone left at home doesn't keep you home
- A quick trip out with the rubbish isn't "away": leaving counts after 10 minutes (at once if the phone has left too)
- New setting "Use for HA's people": lights, heating and everything else that follows your people use cameras and phone together
- The home/away trackers are no longer made disabled by Home Assistant
- A phone that just came home gives "probably <name>" when the face can't be seen
- Better recognition from the body: a stronger model on Normal/High, and a small layer that learns your household from sure visits (also on Light)
- A car that's only parked isn't added to every visit, and its plate isn't read again
- Correcting a name now also corrects who drove the car

## 0.24.2 – 2026-12-29
- Live opens again: the picture now reaches Home Assistant in about 3 seconds instead of over 5, so it no longer says "The camera didn't answer"

## 0.24.1 – 2026-12-29
- People who come out one after another on the same camera are now counted each – not only the first
- A learnt face that can't be made again is kept, never deleted
- No more model warnings filling the log

## 0.24.0 – 2026-12-29
- New person detector (NanoDet-Plus): finds people, cars and pets far better, also in the dark – lighter and faster than before
- Looks closer at the first seconds of a clip, when people are usually in view
- Faces: fixed a wrong input to the face model that made people look alike. Learnt faces are made again by themselves
- Body and clothes: a better and lighter model (OSNet-AIN). It learns again from the next visits
- People seen on two cameras at once are counted once – and different people as different
- A name you pick replaces "Unknown person"
- Coloured frames are added to recent visits that missed them
- New number-plate finder: faster, and Eufy's "SECURITY" watermark is never read as a plate
- Pets: faster, and a stranger of the same breed is no longer taken for yours
- Gait removed – it didn't help on door cameras

## 0.23.2 – 2026-12-28
- Settings: one short line says which switches stay on and why, instead of the same "Used by" line under each of them (and no more mention of the old gait switch)
- "Advanced" under Recognition stays open – it closed by itself every 6 seconds
- The page no longer blinks: the 6-second refresh only touches what actually changed

## 0.23.1 – 2026-12-28
- Recommended level on x64: Normal from 2 cores and 4 GB (it was Light below 4 cores). ARM boards are unchanged

## 0.23.0 – 2026-12-28
- Recognition in three levels – Light, Normal and High – picked by itself for your machine and marked recommended. Advanced turns each part on or off
- Body and clothes (re-ID): a new model knows the same person from behind and across cameras – much better than colours alone. On Normal and High
- High also searches more frames of a clip for the face and keeps the clearest one
- Gait is now part of the level (or Advanced). If you had it on, it stays on
- Who is who: the coloured frames also learn each person's body and clothes

## 0.22.0 – 2026-12-28
- Several people and no face: the picture gets a coloured frame round each person, and the notification asks "Who is in the red frame?", then the blue one, and so on. The visit page has "Who is who?" with a name per colour
- Each name learns its own person's height and clothes. A name on the whole visit with several people learns only when and where – it could have learnt a sister's height and clothes

## 0.21.1 – 2026-12-28
- EufyNest has its own logo: a nest holding a camera eye – in Home Assistant, the app store and the README

## 0.21.0 – 2026-12-28
- Add your dog or cat with a picture: under Animals write its name, pick the kind and add one or more photos. The animal is found, cropped and learnt, so it is known from its first visit. The photo itself is never kept
- Better at seeing dogs far off or in the dark: an animal now counts from a lower score when it is in two frames, or when Eufy itself said "pet". One unsure frame alone still doesn't count
- A visit never gets more names than people seen at once. One person seen by two cameras, or Eufy's name beside a face matched as someone else, no longer becomes two people
- "Delete visit" removes the whole visit – clip, picture and names. What was learnt about faces is kept

## 0.20.0 – 2026-12-28
- Eufy's own person names now land on the right face. Eufy only says who was there, not which face – with two people the name could end up on the wrong one, and then height, clothes and gait learnt the wrong person
- Eufy's picture from the event is matched against the faces in the clips: the face it shows gets the name. The picture is only used in memory and never kept
- With several faces where the others are already known, Eufy's name goes to the one left. Still unclear: no guess – the visit says "Eufy: Bo – which face?" and "Who is it?" stays open
- When it's safe (one person on the clip, or a close picture match), the face is learnt from Eufy's name automatically – at most once a day per person, only a large, clear face. "Not Bo?" undoes it like any other

## 0.19.1 – 2026-12-28
- Tapping a car opens its details again (0.19.0 stopped with an error)
- Quick replies can be turned off per doorbell ("None" under Settings → Notifications) – before, picking none still gave the first 3
- Eufy's built-in quick replies are shown in your language on the buttons; the doorbell still plays its English recording – record your own in the Eufy app to have them in your language

## 0.19.0 – 2026-12-28
- Add a car by hand: Cars → "Add car" with its plate and a name – fitted to your country's plate format, saved and looked up at once (also the `eufy_nest.add_car` action)
- Answer the doorbell from the notification: when someone rings, the notification gets buttons with the doorbell's own quick responses – tap one and the doorbell says it. Pick up to 3 under Settings → Notifications → Quick responses (also `eufy_nest.quick_response`)
- Your own animals: tap an animal on a visit ("Which animal?"), give it a name and say cat or dog – next time the visit says "Felix" instead of "Animal". A new Animals section under People shows them. An unknown animal can notify you (off by default)
- Recognise by gait and build (its own setting, off by default): when the face can't be seen, EufyNest can say "probably Bo (gait, height)" from how someone walks and their build, together with height, clothes, habits, the car that just arrived and who is already home. It is never a sure name; several people never get the same name; and "Not Bo?" takes back everything that visit taught
- Ask Assist: "Who was at the door today?", "When did Bo come home?", "Has the post been?", "Is anyone at the door?" – in Danish and English
- Guess the post: after 5 deliveries EufyNest says when the post usually comes ("between 11 and 12") on the Visits page, in `sensor.eufynest_post_expected` and in Assist
- Who drove the car: when a saved car leaves, the person seen with it is noted – "Bo drove the family car at 08:12" on the visit, in the car's history and in `sensor.eufynest_last_driver`

## 0.18.0 – 2026-12-27
- A day per person: the person's sheet shows today's (or yesterday's) "Home 15:40 · Front door", "Out 18:20", "Seen 21:00 · Garden" – from their visits and, with home/away on, their comings and goings. Tap one to open the visit
- Search the visits: names, cars by name or colour ("white car"), cameras, "today", "yesterday", "this week", "animal", "package", "unknown", "rang" – in Danish or English, every word must match, still grouped by day
- A new "EufyNest" card for your dashboards (pick it under Add card): the latest visits with faces, who is home and a live button per camera – or `view: strip`, one line about the last visit while it's under an hour old. It works through Nabu Casa too. Behind it: `sensor.eufynest_last_visit` (when, who, unknown, cameras, kinds, saved cars, picture, link to the visit) and `sensor.eufynest_visits` (the last 10)
- "Whole visit": a visit seen by two or more cameras can be played as one video, its clips in time order (made the first time, kept with the clips and deleted with them)
- Several people in one picture each get their face: every person in the frame is looked at (not only the largest), and the whole frame is searched for faces too – someone at the edge or half outside the picture is found
- The same person seen by two cameras is one face, not two; and each name appears once on a visit (your own answer wins)
- You can see who is who: each name has a small picture of the face it belongs to, and the visit shows every face with its name (or "Unknown") – tap one to name or correct it
- "Add person" on every visit: pick a face, or just add a name to the visit without one (nothing is learnt then)

## 0.17.0 – 2026-12-27
- More about each saved car after a lookup: variant, fuel, engine power (kW and hp), engine size, first registration, body, doors and seats, weights, towbar and the last inspection with its mileage. Never the VIN
- Cars are compact rows ("white Tesla Model 3 Long Range (2021) · Electric"); tapping one shows everything, the next inspection (Denmark: 4 years after first registration, then every 2 – a warning within 60 days), its buttons and last visits
- Cars looked up before this version are looked up once more for the new details (when there's a key)
- Package alarm, with Eufy's own package detection (doorbells with delivery guard): "Package delivered at Front door" with the picture; taken by someone the house knows is logged quietly ("Anna took the package"); taken by anyone else gives a clear notification; "still there" reminds once, never at night (it waits until 7). A "Package at <camera>" sensor, a 📦 chip and a "Packages" filter. Cameras without package detection don't get it – nothing is guessed

## 0.16.1 – 2026-12-27
- Visits and People redesigned: visits are compact rows grouped by day (Today, Yesterday, …) with a picture, who and the cameras, and an "Unknown" filter; tapping one opens a sheet with one player and a button per camera's clip. People are cards with their face, whether they're home, and how well their face is known; tapping one shows their learnt faces, add picture and their last visits
- "Look up again" on a car says why: found (colour, make, model, year), no key, no such plate, wrong key, no answer, or no lookup for your country. MotorAPI answers that come as a list are read too
- Correct a number plate the reader got wrong: "Correct plate" on a saved car (it's looked up again; merged with another saved car with that plate only after asking), and on a visit's car, where a saved car can be picked
- The misread is remembered for that car, so the same wrong read counts as it from then on
- New action eufy_nest.correct_plate (plate, to)
- An unknown plate's text is no longer written into the app's kept visits – only saved cars' plates are

## 0.16.0 – 2026-12-27
- Car lookup key on the page: Settings → Number plates has a field for your country's key (Denmark MotorAPI, Norway Statens vegvesen, UK DVLA; the Netherlands needs none), with a link to get one. It is tested before it's kept, and saved cars without a make or model are looked up at once
- Every face in a visit can be named: "Who is it?" stays open after a name, ticks the named face and moves to the next – up to 5 faces. The visit shows "Anna and Bo", the notification, sensors and home/away get every name, and "Not X?" works per name
- Add pictures under People: take or pick photos of a household member and their face is learnt (tap the right face when there are several). The photo itself is never kept – only the face print and a small picture

## 0.15.0 – 2026-12-27
- Wrong name? "Ikke Anna?" on a visit: pick the right name (or Unknown). What that visit taught is taken back out, and the right face is taught
- Several people: "Who is it?" shows each face found (up to 3) – tap the face, then the name
- Under People, each person's learnt pictures, small, where one can be deleted (only people you named)
- Better number plates: more frames read, voted letter by letter, fitted to the country's format (Danish: 2 letters + 5 digits, O/0, I/1, B/8 fixed), and a read one letter off a saved plate counts as that car. Unreadable: "Car, plate unknown" with its colour, and "probably <car>" when one saved car has that colour
- "Probably <name>" when the face can't be used: from height at the door, clothes the same day, usual times and a car that just arrived. The face always wins; confirming teaches the clues too
- A bicycle or motorcycle is no longer taken for a car, and a "car" that is too small, too narrow or ridden by a person is checked; bicycles and motorcycles are their own labels
- The page no longer blinks: only what changed is updated – pictures stay, scrolling and typing aren't lost
- Number plates follow the app's own kept setting, and the saved cars, phones and counts are kept in the app too – a late Home Assistant switches nothing off

## 0.14.2 – 2026-12-27
- Today's clips are found again: the HomeBase leaves out the end date of a query, and each day was asked as "that day to that day" – an empty range – since 0.13.0. A day is now asked as that day to the next
- When the HomeBase still lists nothing, its other list (the one the Eufy app's event list uses) is asked too
- After the app is updated, the integration comes back by itself within half a minute – it could stay "no add-on" until the integration was reloaded
- The app keeps the face settings it got last, so a restart no longer switches face recognition off until Home Assistant is back
- After a start (an update), the last day's visits without a clip are checked again (at most 20, from the HomeBase only), with one log line per visit. The visits themselves are now kept across restarts

## 0.14.1 – 2026-12-27
- Clips that are only in Eufy's cloud (the HomeBase listed none for the day, but the Eufy app plays them) are fetched over HTTPS and kept like the others. Not tried on a real cloud clip yet – if it fails, the visit is handled as before
- The visit's own picture is searched for a face again – it never was (a still picture gave no frame), so "Who is it?" was missing on visits that clearly showed one
- The visit's picture goes through the detection too: a car and its number plate are found without a clip
- "Who is it?" also when there's no usable face: a name then names the visit, and the page and notification say the face couldn't be learnt from it
- Eufy's own recognised faces (known people on an event) teach the built-in recognition, under the name Eufy gave – best effort, with faces on
- Debug log: what Eufy's event list returned, and why a face from the picture was or wasn't found

## 0.14.0 – 2026-12-27
- Every setting Eufy has for your camera and HomeBase, as entities – only the ones your model has: Eufy's recognised person, last event, battery temperature, charging details, switches (motion, person, pet and vehicle detection, status LED, night vision, audio recording, light …), choices (power mode, video quality, night vision, sensitivity …), numbers (volumes, clip length …) and the HomeBase's Reboot and Stop alarm buttons
- Eufy's person name that arrives a moment after the event (HomeBase 3) now also reaches the visit and the "Person" sensor
- The same settings on EufyNest's page: Settings → Cameras → Camera settings, and the HomeBase
- Nothing is polled: the values are what Eufy sends, so no battery camera is woken for them

## 0.13.1 – 2026-12-27
- Clips the Eufy app can play are found more often: when the HomeBase doesn't answer or says it's busy, EufyNest asks again, an empty day is asked once more from the day before, and a missing clip is looked for over 30 minutes instead of 4. The log says why a clip wasn't found
- "Who is it?" also when there is no clip: the visit's own picture is searched for a face

## 0.13.0 – 2026-12-27
- Teaching works at night: when the person detection finds nobody in a dark clip, the face is looked for in the clip's own frames. Buttons are only offered when there is a face to learn, and if none is found the notification and the page say "Kunne ikke finde et ansigt i klippet" instead of nothing happening
- An easier name picker: the notification shows the most likely name, "Vælg…" and "Ukendt". "Vælg…" opens EufyNest's page at that visit with its face and every name as big buttons, plus "Ny person…". One tap teaches, and the page and the notification say "Lært: …". The "Flere…" paging is gone
- Clips after midnight are found: the HomeBase is asked for the home's own date(s), both when a visit crosses midnight, also across summer time
- Delete clips: "Slet klip" on each visit, and "Slet alle klip" on Status with the space it frees. What was learnt about faces is kept. A deleted clip's link in a notification says the clip is deleted

## 0.12.3 – 2026-12-26
- Live on EufyNest's page works: it uses WebRTC through Home Assistant like the dashboard card (HLS only for a camera without WebRTC). It also never started in a browser before - a timer bug, now fixed
- The app's live address answers at once and says "still here" while a battery camera wakes, so Home Assistant's own stream no longer gives up; several viewers share one camera stream
- "Log level" is on the page (Settings → Advanced) and synced like the other settings; debug now logs the live path: viewers coming and going, the camera's start and stop, the first video, errors
- Fixed a warning from Home Assistant: a timer in the integration ran outside its event loop

## 0.12.2 – 2026-12-26
- Live on the EufyNest page waits for a battery camera to wake (it said "the camera didn't answer" after a moment)

## 0.12.1 – 2026-12-26
- Clips are found on a HomeBase 3 again: the HomeBase writes its clip times in local time, and the app read them as UTC – every clip came out an hour off its event (in Denmark) and none was fetched. Now read in Home Assistant's time zone, summer and winter
- Live on EufyNest's page uses Home Assistant's own camera stream, like the dashboard card (the old way broke over the sidebar and the phone app). Opened outside Home Assistant, the page says to open live from the card instead of waiting
- The settings no longer bounce between the app and the integration: only a real change is sent, once, and a value just received is never sent back. Two quick changes on the page can't bring the older one back any more
- The Frigate password is logged only the first time it's made
- New option "Log level": debug also logs why a clip wasn't matched (the closest clip and how far off it was)

## 0.12.0 – 2026-12-26
- EufyNest's own page in Home Assistant's sidebar, made for a phone, in Danish and English, light and dark: cameras with live, the visits with clips, people, cars, settings and status
- All settings in one place: the app keeps them, and the page and the integration change the same ones both ways. The integration's Configure now just links to the page (the old form stays under Advanced)
- Plain switches that look after themselves: a feature turns on what it needs, and what is still needed can't be turned off – the page says why
- A short guide the first time: the Eufy connection, phones, names and features suggested from your cameras
- Status with the app's real processor, memory and disk use, the clips' space, recent problems in plain words, and what's missing
- Advanced: help with Frigate (adds the cameras itself when Frigate allows it – with a preview, the old config kept and Undo – otherwise copy and paste) and CompreFace (connect with its admin login once, or paste a key)

## 0.11.0 – 2026-12-26
- All settings in one place: clips, detection, how long clips are kept, live, Frigate and the rest are set in the integration (Devices & services → EufyNest → Configure), in two groups. The app applies them at once, without a restart. Its own Configuration keeps only the Eufy login
- An existing install keeps its settings: the first time, the integration takes over the app's old options
- Turning faces or plates on also turns clips and detection on
- The app puts its integration into Home Assistant when it's missing, and keeps its own copy up to date (option "Install the integration", on by default). A copy from HACS or made by hand is never touched

## 0.10.1 – 2026-12-26
- The first notification of a visit comes at once (within 3-8 s): a person moving in front of the camera kept sending events, and each one pushed the notification further out - it came two minutes late
- A visit never shows an earlier visit's picture: only a picture from its own start on is used; without one yet, the notification goes without and is updated when it comes
- No "Det er …" buttons when the app can't learn faces (its clips or detection are off) - a tap gave only an error in the log; now it says what to turn on. And one repair when faces are on but the app can't do them
- The app's capabilities (clips, detection, face engine, plates, RTSP) as attributes on the connection sensor

## 0.10.0 – 2026-12-26
- Frigate (off by default): an RTSP server in the add-on (MediaMTX, port 8554, always with a login). Mains cameras kept ready are live on it; a battery or solar camera's clip is played in after each visit - Frigate sees the whole event, a few seconds late, and never a live battery camera
- eufy_nest.frigate_config gives ready Frigate YAML for the cameras (live or replayed, retries, recording) to copy
- "Use Frigate's findings" (option, off by default): Frigate's labels, faces and plates join the visit beside EufyNest's own; the most confident wins. Not needed - without Frigate everything works as before

## 0.9.0 – 2026-12-26
- Clips for HomeBase 1/2 and for cameras without a HomeBase (they're their own station): when the station has no database to ask, Eufy's event list is used to find the clip, which is then fetched from the station or the camera's own storage. Each station's way is learnt and kept; the other is tried when it finds nothing. Untested - testers wanted
- A "Clip method" diagnostic per station (station database / Eufy's event list / none yet), and a log line saying which way was used
- A camera without a HomeBase is no longer taken for a dead connection (it has no database for the connection check)

## 0.8.0 – 2026-12-26
- Number plates (off by default, needs detection): read on the cars the detection finds - PaddleOCR's text detector and fast-plate-ocr's reader, on the car's best frames, the most common read wins
- A new car gets one notification with its picture: "Ny bil: AB 12 345 – vil du gemme den?" - save it as a household member's car, type a name in the notification, or "Nej tak" (forgotten, and not asked again for a day)
- A saved car is looked up once in your country (Denmark MotorAPI.dk, the Netherlands RDW, Norway Statens vegvesen, UK DVLA - your own key, checked in the options) and shown as "Mors bil (hvid Tesla Model 3)" - your name always first
- rename_plate, forget_plate and lookup_plate; an unknown plate's text is never written to disk, a log or an entity

## 0.7.2 – 2026-12-26
- The app is built: the test setup on GitHub is fixed (a too new Bluetooth package for Home Assistant's test tools, and a test that depended on timing)

## 0.7.1 – 2026-12-26
- The app is built (0.7.0's tests ran on an old Home Assistant). Needs Home Assistant 2026.10 or newer

## 0.7.0 – 2026-12-26
- Built-in face recognition (YuNet + SFace, in the add-on): no CompreFace needed. Only face prints - numbers - of the people you name are kept, never a picture; an unknown face's print is never kept
- All three combined: Eufy's own names, the built-in engine and CompreFace - agreement is sure, disagreement goes to the most confident, all weak is "maybe". Pick the engines in the options (built-in by default, both once CompreFace is set)
- Teaching (the notification's buttons, teach_face) teaches the built-in engine, and CompreFace too when it's set - so the buttons work without CompreFace
- forget_face deletes a person's prints; faces too small to recognise (far away, blurred at night) are skipped

## 0.6.0 – 2026-12-26
- Home and away per known person, from the cameras only (off by default): you say what each camera sees - the door, or outside - and the order of the cameras, the person getting nearer or further, or a ring tells coming or going. A tracker per known person, made by itself, that you can add to a Home Assistant person
- A "maybe" name or an unclear direction never changes anyone; away only after a seen leaving, never by a timeout
- Teach faces from the notification: an unknown or "maybe" face gets "Det er <navn>" buttons (your household's names, typed once) and "Ukendt" - one tap teaches CompreFace, and the notification says "Lært: Mor ✓". "Ukendt" keeps nothing
- Each person shows how many pictures are taught ("lært 4 billeder (1 om natten)"), and more are suggested until about 5, one of them at night

## 0.5.0 – 2026-12-26
- Faces (off by default): Eufy's own face recognition (the name on the person event) and, if you have it, CompreFace - the person in the visit's best frames is cropped and sent to it, at most 3 per visit
- Combined: Eufy's name first, CompreFace when Eufy has none, the more certain one when they differ; a weak match shows as "maybe"; nobody known is "Unknown person"
- A "Face recognition" switch per camera, "no notification for known people", and the text "Mor ved Fordør" / "Ukendt person ved Fordør"
- teach_face: adds a visit's best face to a person in CompreFace
- Face crops are deleted with their clip, and go nowhere but your own CompreFace

## 0.4.0 – 2026-12-26
- Recognises person, car and animal on the fetched clips (turn on "Recognise", needs "Fetch clips"): a few small frames per clip, by a small model in the add-on - lowest priority, one thread, skipped when the CPU is busy, at most 20 s per clip
- The visit gets its labels and the best frame per label; a frame with the person (or car, animal) becomes the visit's picture. Nothing found and no person from Eufy: "ingen" - no notification
- Notifications only for what you pick: person, car, animal, ring or anything (default person and ring), as "Person ved Fordør → Hoveddør, ringede på"
- "Bil" and "Dyr" sensors per camera, and "Genkendelse tid" (the detection's own time per clip)

## 0.3.0 – 2026-12-26
- Cameras on mains power can be always live: an "Always live" switch per camera - on by itself for mains cameras, off for battery and solar; you can turn it either way, and it's kept across restarts
- Always live: the camera is live in the grid by itself while it's on screen, with no time limit - and still stops when nobody watches. A mains camera with its own RTSP is streamed straight from the camera, so the HomeBase isn't loaded
- "Keep the stream ready" (add-on option, off by default): a mains camera's stream is kept running for others, and started again by itself. Never a battery or solar camera's
- What a camera runs on is read from Eufy itself ("mains", "solar", "battery") and shown on the tile; anything not sure counts as battery. Not tested on mains cameras yet

## 0.2.0 – 2026-12-26
- Clips after events (turn on "Fetch clips"): the clip the camera recorded is fetched from the HomeBase once the event has ended - no camera is woken. Video and sound copied into an mp4, one at a time, kept 24 hours and never more than 500 MB (both can be changed)
- Visits: what all cameras see within 90 seconds is one visit - the cameras in order, whether it rang, its best picture (the doorbell's first)
- A "Visit" event (started, rang, clip, ended) and a "Last visit" sensor on the HomeBase, for automations
- One notification per visit, to the phones you pick (off by default): picture, cameras in order and a tap for the clip - updated as more happens, not sent again. The links are signed by Home Assistant, never public

## 0.1.1 – 2026-12-26
- The app image is built (0.1.0's build stopped on a test setup), and the install steps include the integration from HACS

## 0.1.0 – 2026-12-26
- First version: cameras, doorbells and HomeBase in Home Assistant, a connection that checks itself and reconnects, live video only while watched
