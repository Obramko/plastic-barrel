---
title: A day at the farm
description: What the Farm page asks of you on a phone, when to go to the printers, how to say "I'm going" and how to walk the farm printer by printer.
---

# A day at the farm

This page is for the people who work with the printers: they come to clear plates and check printers,
and do other work in between. At the end of it you can read the **Farm** page on your phone, know when
to go, tell the others that you are on your way, and look at every printer in turn.

The examples follow one morning on a farm with four printers: Luna, Tom, Ginger and Smudge. You are
signed in as socks, with the **Operator** role.

## The Farm page

Open the manager on your phone. The **Farm** page comes first, and the bar at the bottom of the screen
leads to **Farm**, **Notifications**, **Search**, **More** and **Account**. Other pages, such as
**Calendar** and **Printer condition**, are under **More**, and **Search** [finds anything by its
name](#find-anything-by-name).

![The Farm page on a phone: Time to go, Smudge to check, the visit after at 10:22, I'm going, Presence, and Smudge under Needs you](../../screenshots/en/farm-phone.png)

From top to bottom the page shows:

1. The **Auto starts** switch, **Off** or **On**, with who switched it and when. See
   [Let the farm start prints](scheduler.md).
2. **Next visit**: when to go and what to do there. The next section explains it.
3. **Needs you**: every printer that waits for a person now, in groups, such as **Check**, **Clear the
   plate** and **Confirm start**. **Link filaments** names a [new filament
   profile](confirm-starts.md#a-new-filament-profile) and the plates that wait for it while the printers go on.
4. **Places**: all printers, in the racks and tables they stand in. While the scheduler runs, the tile of
   a printer in **Auto** says what it takes next, such as **Next: Wand handles x4 · Day**. On a phone the
   places start closed; tap one to open it. The button beside **Places** chooses how printers look on
   your phone, from **Cards** to **One table**. The choice is yours alone, and your computer keeps its
   own. **Cameras** shows a large live picture from each printer's camera, with its state under it;
   only the cameras on the screen play, so scroll to see the others. The small spool beside a printer's
   name says [whether it has filament](spools.md#see-whether-a-printer-has-filament).

### Filter the places

**Filters** beside **Places** narrows the places to the printers you want: one **Place** or a whole
location, one **Model**, one **Tag**, and any number of states, such as **Idle** and **Finished, clear
the plate** together for the printers that can take a plate soon. Each state shows how many printers are in it. On
a computer the page follows each change at once; on a phone press **Show** with the number to see them.

![The Farm page with the Filters popover open: Printing is ticked, and the places show 2 of 4 printers](../../screenshots/en/farm-filters.png)

The heading then says how many printers are shown, such as **6 of 60**, and each filter in use sits under
it with a cross that clears it. Places without a matching printer are hidden. **Next visit** and **Needs
you** always show the whole farm.

Your browser remembers the filters: the **Farm** page opens with the ones you used last, until you clear
them. A printer opened from a filtered page keeps them, so its previous and next buttons and
**Walk-through** go through the filtered printers only.

## Find anything by name

**Search** opens a field over the page you are on. On a computer, press Ctrl+K (⌘K on a Mac) on any page,
or use **Search** at the top of the menu; on a phone it is in the bar at the bottom.

Type part of a name: a printer, an order, a product, a part, a plate, a customer, a queue or a page of
the manager. For example, `mouse lid` finds the plate "Laser mouse: lid ×4". The words can come in any
order, and capital letters do not matter. Pages are found by their English and Ukrainian names. If you
typed with the wrong keyboard layout on, the search tries the other one and says so.

![The search over the Orders page: typing laser finds the order Laser mice, the product and the part Laser mouse and a plate, each under its heading](../../screenshots/en/quick-search.png)

- The first result is chosen already, so Enter opens it. The arrow keys choose another, and Escape
  closes the search. Ctrl+Enter (⌘Enter on a Mac) opens the result in a new tab.
- A heading shows five results at first; **8 more** under them shows the rest, up to 20. If there are
  more still, type a little more of the name.
- Archived things and closed orders come last, with a word that says so. An archived printer is not found.
- You find only what you may see. Without the right to see orders, for example, you find no orders.
- A customer opens at their line on the **Products** page, and a queue at its place among the queues.

The results can also stand in one list, with the best match first and the kind beside each. Choose
**One list** under **Search results** on the **Personalisation** tab of your account. The same setting
on the **Personalisation** tab of the farm settings is for everyone who has not chosen.

The search is not on a kiosk or in the walk-through.

## Next visit

A visit is one trip to the printers. The manager puts printers that are ready close together into one
visit, so you clear several of them on one trip.

The big line says when to go:

- A time, such as **10:22**, and how long until then: you can go at that time.
- **Go now**: something is ready, and you can go.
- **Time to go**: the manager calls you. Printers are waiting, or will wait if nobody comes.

Under it, **On shift** names the people who are at the farm at the time of the visit, each with the time
they leave that day, such as **socks until 18:00**. A lunch break does not end anyone's day: the time is
when they leave after it. When the location has working hours and nobody on shift stays as long, the
next line says when those hours end, such as **Working hours until 20:00**.

A list says which printers to visit, in the order they are ready, with what to do at each: **Clear the
plate**, **Change the spool**, **Check the printer** or **See why it paused**. The time beside each
printer says when it is ready, or how long it has waited.

Further down you may see:

- **The visit after** and its time: the visit that comes after this one.
- A warning that a printer is ready soon after the farm empties, and how much idle time staying a little
  longer would save.
- **Nobody is called**: the printers that wait are within what the farm allows to stand idle. You can
  still go.
- **Nobody is called while clearing is on hold**: see
  [Clearing holds and print blocks](holds-and-blocks.md).

The **Calendar** shows the visits planned for the rest of the day and the week. See
[Tell the farm when you are there](presence.md).

### Who is called

When it is time to go, the Telegram bot reminds the group chats of the farm and the private chats of
the people on shift. A person with no schedule is never on shift, so they get no private reminder. While
a clearing hold lasts, nobody is reminded.

## Say "I'm going"

Press **I'm going** on the **Next visit** card, or the same button under the bot's reminder. Everyone
else then sees that you are on your way, and the bot stops reminding the others about this visit.

![The Next visit card after I'm going: You're on your way, with the Not going button](../../screenshots/en/next-visit-going.png)

The card now says **You're on your way** until you have done what the visit was for: cleared a plate,
checked a printer, replaced a spool or let a paused print go on. Once no printer of the visit waits for
a person, you are no longer on the way either. If nobody does any of that within 30 minutes, everyone is
reminded again. Changed your mind? Press **Not going**; the others are reminded again too. Taking it
back within two minutes reminds nobody.

Only one person is on the way at a time. If someone else presses **I'm going** after you, they take
over. Your visit counts as done as soon as anyone clears a plate or checks a printer at the farm.

### The farm gets ready for you

Once you press **I'm going**, the farm turns on the lights of the printers that wait for you: a plate
to clear, a check, a paused print. Printers that are still printing stay dark, so the light shows you
where to go. A printer that starts to wait while you are on your way gets its light then. A light that
someone watches through a camera, or one set to off by hand, is left as it is.

If the farm owner switched on **Heat the nozzle for a visit**, the farm also heats the nozzle of a print that paused
because the filament ran out, jammed or has to be changed. It heats to the temperature the print's file
gives that filament, or to what the print ran at when the file does not say. Tiger runs out of filament,
its runout macro switches the nozzle off, and you press **I'm going**: by the time you reach Tiger its
nozzle is back at 220 °C. A pause without a known cause is never heated, since someone may be working
at the nozzle. The bed is never heated.

As you work, each printer you are done with drops out: its light goes off two minutes after you
cleared its plate, checked it or replaced its spool. The rest ends ten minutes after the last thing
you did at the farm. Then the farm sets every nozzle it heated back to what it was, but only while the
print is still paused and nobody has changed the temperature since. Once you replace a spool, the
heat of that printer is yours and the farm leaves it alone.

If you press **Not going**, or your 30 minutes run out before you did anything, the lights go off and
the heat goes back at once. If someone takes over, the farm keeps everything ready for them. Clearing a
plate or checking a printer without pressing **I'm going** starts the same, so the rest of the farm
is ready while you walk round.

The two switches live in the settings. **Light the printers for a visit** is on by default; it is with
the light defaults on the **Lights** tab of the farm settings, and each person can change it for
themselves in their own light settings, which count while they are the one on the way. **Heat the
nozzle for a visit** is off by default; it is beside **A long pause with a hot nozzle** in the farm
settings, and a model, a profile or a printer can set its own. Leave it off on printers whose own
filament change macro heats the nozzle.

![Light the printers for a visit, set to On, with the farm and personal level icons](../../screenshots/en/visit-lights-setting.png)

![Heat the nozzle for a visit, set to Off, with the farm, model, profile and printer level icons](../../screenshots/en/visit-heat-setting.png)

Saying "I'm going" needs the `printers.operate` permission; operators and admins have it.

## Walk the farm

**Walk-through** at the top of the **Farm** page shows the farm one printer at a time, full screen:
the camera, the state, and the buttons you need at the printer.

![The walk-through on Smudge: no camera, Needs a check, First connection, and the Checked, ready to run button, with Luna and Tom below](../../screenshots/en/walk-through.png)

- Swipe left for the next printer and right for the previous one, or press the buttons with their
  names at the bottom.
- The play button in the top corner starts a slideshow, which moves to the next printer every 10
  seconds. A tap restarts the count without stopping the show.
- **Open printer** opens the printer's own page; the cross closes the walk-through.

The order is the farm's: place by place, row by row, then the printers without a place.

## Next

[Tell the farm when you are there](presence.md).
