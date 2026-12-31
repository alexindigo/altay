# Using Altay

For the person who runs Altay for a family. How to install, update and back up
is in [INSTALL.md](INSTALL.md).

Altay is new. [What has been tried](#what-has-been-tried) says which parts of
this guide were not tested on real devices.

**Words:** Home is Altay on your own machine. The Facade is the optional Altay
on a public server. The web pages call it the "public server", and what happens
there "Away".

1. [The web pages](#the-web-pages)
2. [People](#people)
3. [Devices](#devices)
4. [Calendars and address books](#calendars-and-address-books)
5. [Conflicts and edits that were not applied](#conflicts-and-edits-that-were-not-applied)
6. [History](#history)
7. [The public server](#the-public-server)
8. [What is encrypted, and what is not](#what-is-encrypted-and-what-is-not)
9. [When something goes wrong](#when-something-goes-wrong)
10. [Backup and restore](#backup-and-restore)
11. [What you may notice, and why](#what-you-may-notice-and-why)
12. [What has been tried](#what-has-been-tried)

## The web pages

Open `https://` and your name, such as `https://sync.example.com`, in your home
network. The pages exist only at Home, never on the public server.

On Android 17, the browser needs the permission for the local network to open
them. Chrome asks for it. Firefox may only say "Unable to connect": then allow
it in the settings of Android, on the page of that app.

They are for managing. Events, tasks and contacts are made and changed in the
apps.

**Overview** shows what needs you: conflicts, a full disk, a problem with the
certificate or the public server, a removal that is not finished. Altay sends no
messages, so look there now and then.

The menu under your name has **Public server** and **Settings**.

## People

The first person is the admin. There is only one admin, and this cannot be
handed over.

Under **People**, add the others. Everybody starts with a calendar and an
address book that only they can see.

- The **username** cannot be changed later. It cannot have spaces or `@`, `:`
  and `/`.
- A **web password** is optional. With it, a member can sign in and see their
  own devices and calendars, change that password, and set up a device of their
  own again that never connected. They cannot change anything else there. Apps
  never use the web password.
- If a member forgets the web password, set a new one on the page of that
  person.
- If the admin forgets theirs, `altay password <name>` on the machine at home
  sets a new one, also while Altay runs. `<name>` is the username. The command
  asks for the password and then signs out all browsers of that person.
  [INSTALL.md](INSTALL.md#a-forgotten-web-password) has it for each kind of
  installation.

After 10 wrong web passwords for one username, signing in with that name is
paused for 15 minutes.

**Removing a person** also removes their devices and everything they own. For
each calendar or address book that others use too, the page asks whether
somebody else gets it. What you do not give away is removed for everybody.

## Devices

Every phone and computer gets its own password. So you can remove one without
touching the others, and you see when each last synced, at home or away.

Under **Devices**, choose **Add a device**, then the person and the app. The
password is four words, such as `walnut-candle-oyster-velvet`. It is shown only
once, and nobody has to remember it. Capital letters, spaces and hyphens in it
do not matter.

**The page was closed too early, or the password is lost?** Open the device. As
long as it never connected, its page says so and has **Set up again**: the
device gets a new password, and the old one stops working, at the public server
as soon as Home reaches it. A device that has connected, at home or away, has to
be removed and added again.

A device can be added only when Altay has a name and a valid certificate.

A device sees everything that its person can see. If you share a calendar later,
it appears on all their devices. In DAVx5 it has to be switched on first.

### iPhone

A profile sets up calendars and contacts together. Nobody has to sign in on the
iPhone for it, so this is also the way for the phone of a child:

1. On a computer in your home network, add the device. The page shows a QR code.
2. Connect the iPhone to the Wi-Fi at home, open **Camera**, point it at the
   code and tap the link. Without a camera, type the address below the code in
   Safari. Tap **Allow**, then **Close**.
3. Open **Settings** and tap **Profile Downloaded**. Tap **Install** at the top,
   and enter the passcode if iOS asks for it. Tap **Install** again until it
   says **Profile Installed**. iOS keeps a downloaded profile for 8 minutes
   only.
4. The page on the computer shows when the profile was loaded, and when the
   iPhone has signed in, at home or at the public server. Choose **Done**.

The address works for 15 minutes, and only for 5 after the profile was loaded.
**New address** makes another one and ends the one before. If the iPhone says
that the address does not work, its time was over.

Altay signs the profile with its certificate, so that iOS does not warn. It does
in two cases, and tapping **Install** again is right in both:

- **Not Verified:** the iPhone does not know who has made the certificate of
  Altay, or the certificate has ended. If you have an authority of your own,
  install its certificate on the iPhone first, because Calendar and Contacts
  need it too. Then switch it on under **Settings**, **General**, **About**,
  **Certificate Trust Settings**.
- **Not Signed:** the certificate of Altay cannot be used for signing. Its log
  says why.

Some months later, **Settings** may show an installed profile as **Not
Verified**, because the certificate of that time has ended. The accounts go on.

If Safari cannot open the address, or shows an empty page, the iPhone is not in
your home network. If you have opened the pages as `localhost`, there is no
code, because no phone can open that address: use the name of Altay instead.

On the iPhone itself, open the pages in Safari, sign in and add the device
there. Then the page has a button instead of the code. Sign out of the pages
again if it is not your phone.

The profile has the password in it, so the address is a secret as long as it
works. If you have opened the pages with `http://`, the profile crosses your
home network without encryption. Do not keep a copy.

By hand: in **Settings**, **Apps**, **Calendar**, open the accounts, add an
account of the type **CalDAV**, and enter the server, the username and the
device password. Do the same under **Contacts** with the type **CardDAV**. For
the server the name alone is enough, such as `sync.example.com`. If iOS says
that it cannot connect using SSL, Altay was busy: tap **Cancel**, wait a minute,
and tap **Save** again.

If **Reminders** is switched on for the account and there is no task list, the
iPhone makes one. It is then under **Calendars** as "Reminders".

### Mac

Open the pages on the Mac, add the device, download the profile and open it. Or
add it somewhere else, and open the address from the page on the Mac. Then
search for **Device Management** in **System Settings** and install it there.

Users of other servers report that the Contacts app of the Mac shows only one
address book of an account. An iPhone shows all of them.

### Android with DAVx5

1. Install DAVx5 from
   [F-Droid](https://f-droid.org/packages/at.bitfire.davdroid/) or
   [Google Play](https://play.google.com/store/apps/details?id=at.bitfire.davdroid).
   **Start it once and choose "All of the below"** on its page for permissions.
   On Android 17 one of them is for the local network: without it, DAVx5 cannot
   reach Altay at home.
2. If you have opened the page of the device on the phone itself, tap **Open
   DAVx5**. It fills everything in. Firefox first asks whether to open the app.
   If nothing happens, DAVx5 is not installed. By hand, add an account with
   **Login with URL and user name**, and enter the address, the username and the
   password from the page.
3. DAVx5 proposes the username as the name of the account. Enter your email
   address instead, because this name becomes the organizer of your events with
   guests.
4. **Switch on each calendar and address book.** At first none is on. If one is
   missing, use **Refresh list**.

On a computer, the page has a QR code that fills everything in too. It needs a
scanner app that can open links of other apps, such as Binary Eye, and DAVx5 has
to be installed first. If the scanner offers to search the web for the code,
look whether DAVx5 is there. Do not search: the code has the password in it.

Tasks need an app of their own, such as OpenTasks.

- **"Couldn't find CalDAV or CardDAV service"** sounds like a wrong address. On
  Android 17, look at the permission for the local network first, above all when
  it has searched for two minutes. If the password is wrong, it says further
  down "The server rejected the login".
- **Changes by others arrive only every 4 hours.** Your own go out by
  themselves. Set a shorter interval in the settings of the account, or use
  **Synchronize now**.
- **While the internet connection of your home is down, DAVx5 does not sync, not
  even with Altay in the same network.** Android then takes the network for
  unusable, and DAVx5 waits until it is back, without a message. **Synchronize
  now** does nothing either. Your changes stay on the phone and go out
  afterwards. Altay cannot change this.
- A calendar that is new, or shared with you again, needs **Refresh list**, and
  then its switch.
- **A calendar that was removed, or is not shared with you any more, stays on
  the phone**, and DAVx5 reports "HTTP 404 Not Found". It goes with **Refresh
  list**. A change that was still waiting on the phone is then gone.
- If you removed the device and added it again, DAVx5 says "Authentication
  failed". Only enter the new password in the settings of the account. Nothing
  is lost or doubled.
- DAVx5 normally syncs only events from the last 90 days on. **Past event time
  limit** in the settings of the account changes that. Older events are still in
  Altay.
- If you edit a contact, Android makes its photo smaller, for everybody. The
  version before is in the history.
- If you move an event to another calendar, Android makes a new one there.
  Details that Android does not know are missing in it. The original is in the
  history.
- An event without a time zone gets the one of the phone when you edit it there.

### Thunderbird

1. In the calendar, choose **New Calendar**, then **On the Network**. Enter the
   username and the address, and then the password.
2. In the address book, add a **CardDAV** address book with the same details.

- For an address book, a wrong password only gives "Failed to connect". Click
  again, and it asks for the password again.
- "An error has occurred" when you save can mean that Altay could not be
  reached. Thunderbird keeps the change and sends it later.
- After a time without a connection, Thunderbird can ask about your own change:
  "This item has recently been changed on the server". It then had sent the
  change twice, and the first one is saved. **Discard my changes and reload**
  shows it. If somebody else really has changed the event meanwhile, the
  question is the same, and the change that you discard is under **Conflicts**.
- A calendar that was removed at Home stays in the list with its events, also
  after Thunderbird was started again. Remove it there by hand.
- **If you may no longer change a calendar, your next change there is gone**,
  without a message, and it is not under **Conflicts**. Thunderbird learns only
  later that the calendar is locked.
- Thunderbird saves a contact without checking whether somebody else has changed
  it. The last one who saves wins. The version before is in the history.

### Other apps

Add the device as **Thunderbird** and give it a name of your own. The choice
only decides which steps the page shows. Then enter the address, the username
and the device password in the app.

#### GNOME (Calendar, Contacts, Evolution)

Add the account in **Settings**, **Online Accounts**. The name of the server is
enough.

- If only contacts appear and no calendars, remove the account there and add it
  again. The switch **Calendar** does not help. It can happen when very many
  devices sign in at the same time, such as after a restart of Altay.
- **GNOME saves and deletes without checking whether somebody else has changed
  the event or contact.** The last one who saves wins, and nobody is told. The
  version before is in the history, not under **Conflicts**.
- **If Altay cannot be reached when you save in GNOME Calendar, the change is
  gone**, without a message. Evolution shows an error and keeps its window open.

#### KDE (Merkuro, KOrganizer, KAddressBook)

Enter `https://` and the name, such as `https://sync.example.com`. Add the
account twice: once as **CalDAV** for calendars, once as **CardDAV** for
contacts.

- "HTTP error (503)" when you add the account means that Altay is busy. Try
  again in a moment.
- After an error, KDE waits about 5 minutes before it looks for changes again.
  Your own changes are kept.
- If you typed a wrong password first, KDE goes on using it after you entered
  the right one, and no calendars appear. Signing out of the computer and in
  again should help. We only tried to start that part of KDE again, and that
  did.
- Leave the computer on until everything is there. If the first download was
  interrupted, events can be missing for good. Then remove the account and add
  it again.
- KDE loads only events from the last 3 months on. **Limit retrieval time
  range** in the settings of the account changes that. Older events are still in
  Altay.
- KDE lets you change an address book that you may only view, or a calendar that
  you may no longer change. Altay refuses it, but KDE goes on showing the change
  on this computer.

## Calendars and address books

A calendar that you make in the pages has either events or tasks, because some
apps cannot show both together. For tasks, make a calendar of its own.

An app can also make a calendar for several kinds. DAVx5 proposes events, tasks
and notes together. That works, and the pages then say "Events, tasks and
notes". For only one kind, untick the others there: this cannot be changed
later.

Everything has one owner. Under **Calendars**, **Manage**, the admin shares it
with others, to **view** or to **view and change**. This is for all devices of
that person, after their next refresh.

If you lower the access of somebody to **view**, a change that their app still
sends is refused and not kept, also not under **Conflicts**. Apps that show an
owner, such as DAVx5, name the person who uses them, also for a calendar of
somebody else; the pages show the real owner.

The name and the color are the same for everybody. Whoever may change a calendar
may also change these.

**Replace the encryption key** on the page of a calendar stores changes from
then on with a new key. What was stored before can still be read with the old
one. You seldom need it: when a public server is removed because somebody may
have had access to it, Altay replaces the keys of all calendars by itself.

### Somebody deletes a shared calendar

| # | Who deletes it in an app   | What happens                                                                                                                                                       |
| - | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Somebody it is shared with | It disappears from all devices of this person. Nobody else loses anything. The admin can share it with them again                                                  |
| 2 | The owner                  | **It is removed for everybody**, as with **Remove calendar** in the pages                                                                                          |
| 3 | Anybody, away from home    | Altay refuses it. Calendars can only be made and removed at home. DAVx5 says that the server denied the request, and the calendar stays. Other apps were not tried |

DAVx5 warns that a calendar "will be removed permanently, both locally and on
the server". For a calendar of somebody else that is not so: only your own
access ends.

A calendar that was removed for everybody does not come back, also not when you
make one with the same name. Its history can still be read, but nothing can be
restored into it. The only way back is a [backup](#backup-and-restore). With a
public server that needs more steps, which are described there.

## Conflicts and edits that were not applied

Both are under **Conflicts**. You never have to do anything there: the event
stays as everybody sees it now.

**A conflict** appears when an event was changed at home and away before the two
servers could compare. The version that was saved later is shown. The other one
is listed beside it, and you can choose it instead. If the clocks of the two
servers are more than a minute apart, the page warns you, because then the later
time may be wrong.

**An edit that was not applied** comes from an app that had an old copy. Mara
changes an event, and Jun changes it too, on a phone that has not refreshed yet.
Altay refuses the change of Jun, as the standard says. Apps react in different
ways:

- An iPhone drops the change, shows the version of Mara, and says nothing.
- DAVx5 and KDE also drop it and say nothing.
- Thunderbird asks. **Discard my changes and reload** takes the version of Mara,
  **Submit my changes anyway** overwrites it. It asks the same when Mara has
  deleted the event. Then "Submit" creates it again.
- **GNOME does not ask Altay to check.** The change of Jun replaces the one of
  Mara, and nothing is listed here. Her version is in the [history](#history).

Altay keeps what was refused and says whose device it came from. **Restore**
saves it again for everybody.

A choice or a restore always saves the **whole** event. Altay never combines the
place from one version with the time from another.

### How long they are kept

In **Settings**, **Conflicts**, you set after how many days they are deleted. It
is 180 days unless you change it.

- **Deleted means really deleted**, also from the history. The event itself
  stays as it is. An older backup still has the version.
- Only the version that lost is deleted then. What it had replaced itself stays
  in the [history](#history) like every older version.
- The days count from when Home first received the conflict, not from the date
  of the event.
- If you make the time shorter, older ones are deleted right away. The page asks
  first.
- A version that the public server has not received yet waits until it has.

When the name or color of a calendar is changed at home and away at the same
time, the later change wins; the other one is not listed as a conflict, and
Altay deletes it after the same number of days.

**Unreadable edits** are different. Home received something from the public
server that it could not open or check. It put it aside and changed nothing. Ask
the person who made the change to enter it again. This should not happen in
normal use; if it does so often, see
[broken into](#the-public-server-was-broken-into).

## History

Under **Conflicts**, below what needs attention, is everything that was changed
or deleted, the latest first. Open an event, a task or a contact to see its
versions and to restore one, also after it was deleted.

An older version is kept for at least 180 days after it was replaced. The
setting for conflicts does not change this, except for a version that lost a
conflict: it goes after the days you set. An event that was made and never
changed or deleted has no history, so it is not in the list.

The history says when each version was saved, and at home or away. It does not
say by whom.

## The public server

You need it only if phones should sync away from home. Without it, a phone keeps
its copy while it is away, and syncs when it is back.

How to start and pair it is in [INSTALL.md](INSTALL.md#6-add-a-facade). In
short: start Altay there, copy the code from its log, and enter it in the pages
under **Public server**, together with the address of that server. The code
works once, for 15 minutes.

It carries all calendars and address books. There is no setting yet to keep one
of them at home only.

### When Home and the public server exchange changes

Home checks in with the public server:

- every 5 minutes,
- within a second or two when something was changed at home,
- a second or two after something was changed away, because the public server
  tells it, unless [a setting](INSTALL.md#10-settings) switches that off,
- at once when a phone comes home that has seen something newer away, and
- when you press **Check now** on the overview or under **Public server**.

So a change is almost at once on the other side. If the public server cannot
tell Home about it, a change made away is at home after 5 minutes at most. The
overview says when Home last checked, and when it will check again. A check that
fails is tried again soon. The pages only say that the public server cannot be
reached when that goes on for 10 minutes, or when a change made at home has
waited for more than a minute.

The first sign-in of a device away is told at once too. After that, **Last
seen** comes with these checks, so for a device away it can be 5 minutes behind.

### While the public server cannot be reached

Both servers go on alone. Nothing is lost, and Home tries again by itself.

| # | What                                                    | While it is down                                                                                        |
| - | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1 | Reading and changing what is there                      | Works at home and away                                                                                  |
| 2 | Changes from the other side                             | Arrive when Home reaches it again                                                                       |
| 3 | New calendars, new devices, sharing                     | Work at home at once. Away, when Home reaches it again                                                  |
| 4 | **Removing a device or taking access away**             | Works at home at once. **Away, the device can still connect** until Home reaches it again               |
| 5 | A phone that has already seen something newer elsewhere | Its refresh waits, so that nothing goes backwards. It can still send changes. Not every app can do this |

If it is the internet connection of your home that is down, DAVx5 at home waits
too: see [Android with DAVx5](#android-with-davx5).

If Home is off, phones away go on with the public server. Phones at home have to
wait, because at home the name leads to Home.

### The server gets another address

Apps find the public server by the public name, but Home has its address. So
change both: the entry in the public DNS, and the address in the pages, under
**Public server**, with **Change**. The pairing stays, and no device needs
anything.

If you do not know why Home cannot reach it, the same page helps. When nobody
answers, it says which address Home tries and what to look at.

## What is encrypted, and what is not

| # | Where                       | What protects the data                                                                                                                                                                                                                      |
| - | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Between apps and Altay      | HTTPS. Without it, calendars and contacts are refused                                                                                                                                                                                       |
| 2 | Between Home and the Facade | TLS, and each accepts only the other one that it was paired with                                                                                                                                                                            |
| 3 | On the disk of the Facade   | Events, contacts and names of calendars are encrypted. A copy of the disk still shows how many devices and entries there are, about how large they are and when they changed. It also has your public name and the key of the certificate   |
| 4 | In a Facade that is running | **Not protected from someone who controls the server.** The Facade can open the data of a person while one of their devices is syncing. Someone who breaks in can read it then, and learn the passwords of these devices. Phones sync often |
| 5 | At Home, and in backups     | **Not protected.** The keys are stored with the data. Whoever has the machine or a backup can read everything                                                                                                                               |

So choose a public server that you trust, or run only Home. After a break-in,
Altay replaces the keys and has the certificate revoked, and you add the devices
again. [The steps](#the-public-server-was-broken-into) are below. What somebody
has read by then stays read.

## When something goes wrong

### A phone is lost

1. Under **Devices**, open it and choose **Remove device**. At home its password
   stops working at once.
2. With a public server, look whether the page says **Removal pending**. Then
   the phone can still sync there until Home has reached the public server.
   **Check now** under **Public server** tries it at once.
3. What is already on the phone stays on it. Altay cannot erase it. Use Find My
   on an iPhone or Find Hub on Android.
4. Look at the history for changes and deletions that nobody of you made, and
   restore what was lost.

If the phone is found, add it as a new device. A removal cannot be undone.

### Somebody copied the disk of the public server

This can be a stolen disk, or a snapshot at the provider. Events, contacts and
names in it are encrypted, and the passwords of the devices are not in it.
Trying out all passwords of four words would take a computer thousands of years.
But the disk has the key of your certificate. So do steps 1 to 3 of the next
section. The devices need new passwords only if somebody may have used that key
to pretend to be your server.

### The public server was broken into

Somebody who controls the running server can see what your devices sync, learn
the passwords of these devices, and change or delete events and contacts. They
cannot add people or devices or give access: Home does not take that from the
public server. Assume that everything which synced there has been read.

1. Turn the server off. As long as your public name leads to it, it could get a
   new certificate.
2. In the pages, under **Public server**, choose **Remove server** and tick
   **Somebody may have had access to it**. Changes that had not reached Home are
   lost.
3. Set up a new server from nothing, and [pair it](INSTALL.md#6-add-a-facade).
4. Remove every device that may have synced away from home, and add it again
   with a new password. **Altay cannot do this for you.** The pages do not show
   where a device was, so if you are not sure, do this for all of them.
5. Look through the conflicts and the history for changes that nobody of you
   made.

After step 2, Home has the certificate revoked and gives every calendar and
address book a new key. If something of that fails, Home tries again until it
has worked. The new server gets a new key for its certificate too. Until it has
that certificate, phones may not connect, also not at home.

What somebody has copied already stays readable for them. And not every app
looks whether a certificate was revoked. The old one ends by itself after at
most 90 days.

### The public server is lost

Set up a new one and pair it, after you have removed the old one in the pages.
Home sends everything again. Changes made away that had not reached Home are
gone, also from the phones after their next refresh.

Meanwhile Home goes on with the last certificate until it ends. After that, apps
cannot connect at home either, until there is a new public server or a
[certificate of your own](INSTALL.md#1-before-you-start).

### The certificate could not be renewed

The overview says so after the next check, within 5 minutes. Your phones notice
nothing: both servers go on with the certificate that they have, and the page
says until when it works. That is normally about 30 days.

Most often the public name does not lead to the public server any more, or its
port 80 is closed. The page and the log of the public server say what the
certificate service met. When that is corrected, Altay gets a new certificate by
itself, normally within a day.

### The disk is full

New changes are refused, and the overview says so. Deleting still works. Make
room, and the notice goes away by itself. If the disk of the public server is
full, make room there; nothing that waits is lost.

## Backup and restore

Altay does not make backups by itself. Run the
[command](INSTALL.md#8-backup-and-restore) regularly, for example every night
with cron or a systemd timer, and keep a copy on another machine. A backup is
not encrypted: whoever has it can read everything.

**The public server is not a backup.** Only Home has the keys. If Home is gone
and there is no backup, a new Home cannot open what is on the public server.

### What a restore brings back

| # | Without a public server                           | With a public server that is still paired                                                                                                                                                        |
| - | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Everything is as it was at the time of the backup | The public server then sends back all changes that it had received. **This includes deletions**                                                                                                  |
| 2 | Later changes are gone, also from the phones      | Only what had not reached the public server is gone. That includes edits listed as not applied after the backup. One exception: a new calendar that no device in the backup could use, see below |

So with a public server, a normal restore repairs a broken Home, but does
**not** bring back a calendar that somebody deleted. For that:

1. End the pairing **on the public server** first, with `altay unpair --yes`.
   [INSTALL.md](INSTALL.md#end-the-pairing) has the commands. What only the
   public server has is lost then.
2. Restore the backup at Home and start it.
3. In the pages, remove the public server. The backup still knows the old
   pairing.
4. Pair again, with the new code from the log of the public server.

Everything is then as it was in the backup. **All later changes of the whole
family are lost.** For a single event, use the history instead.

### What Altay asks afterwards

Everybody has to sign in to the pages again. The overview shows **Home was
restored**, with a page to check.

If you put back a snapshot of the whole machine or a copy of the database
instead, the overview first asks **Did you restore Home?** Say yes only if you
did. If you did not, somebody else may control the public server: choose **No**
and remove it.

What to check after a restore:

| # | What to look at                  | Why                                                                                                                                                                             |
| - | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Every device                     | One that you removed after the backup can be back, if the public server had not heard of it. Remove it again                                                                    |
| 2 | Devices to add again             | They were added after the backup. Home does not know their passwords or names, only how many the public server had. Without a public server the page cannot tell you            |
| 3 | Differences in access            | When the backup and the public server disagree about who may use a calendar, Altay takes the lower access and lists it. You can give it again with one button                   |
| 4 | A calendar that cannot be opened | It was made after the backup, and no device in the backup could use it, so its key is lost. Altay stops and asks. Try a newer backup first. If you go on, its contents are lost |

**Finish review** works when everything from the public server has arrived.
Until then some events can be missing.

After a restore from a backup that is more than 180 days old, events that were
deleted since then can come back.

## What you may notice, and why

**On ordinary days**

| # | You notice                                                               | Why                                                                                                                                                                                 |
| - | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | An event that you just saved changes back                                | Somebody else had changed it before your phone refreshed. Your version is under **Conflicts**                                                                                       |
| 2 | An event that you deleted is still there                                 | Somebody changed it at the same time on the other server. A change wins over a deletion there                                                                                       |
| 3 | An event is gone although somebody had just changed it                   | An iPhone and GNOME delete without asking whether there is a newer version. Both versions are in the history                                                                        |
| 4 | An invitation appears twice for a moment                                 | Two phones accepted it, one at home and one away. Then one is left, and the other is listed as a conflict                                                                           |
| 5 | You changed and moved an event in one go, and only the move is there     | Somebody else had changed the event, and your phone had not seen that. Your change is under **Conflicts**. This can also happen once on a phone that has just come home             |
| 6 | You moved an event on an iPhone, and a change by somebody else is undone | The iPhone writes its own older copy after a move. Altay usually notices, but not if the change came before its last restart or from the other server. The change is in the history |
| 7 | After a restart or an update, every app looks through all calendars once | Altay no longer knows what each app had seen. Unchanged events are not downloaded again                                                                                             |

**While Home cannot reach the public server, or between two checks**

| #  | You notice                                             | Why                                                                                                                                                                                                                                                                     |
| -- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8  | You saved an event at home, left, and it disappears    | The phone had not refreshed before you left, and the public server does not know the event yet. It comes back with the next check                                                                                                                                       |
| 9  | A calendar does not refresh                            | The phone has seen something newer on the other server. Altay lets it wait instead of showing it an older state                                                                                                                                                         |
| 10 | On Android or with KDE, events disappear and come back | KDE, and DAVx5 with its normal settings, do not tell Altay what they have already seen, so Altay cannot let them wait. In DAVx5, empty **Past event time limit** in the settings of the account, and the phone keeps the new state. It then also loads all older events |
| 11 | A new calendar is missing away from home               | The public server does not know it yet. A phone that has it already keeps it, and DAVx5 says "Couldn't refresh collection list" until Home has reached it                                                                                                               |
| 12 | An event changes once more after a check               | It was changed on both sides, and the later change is shown everywhere now                                                                                                                                                                                              |

**After a restore, a new public server, or a removed calendar**

| #  | You notice                                        | Why                                                                                              |
| -- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 13 | Events are missing for a short time               | They are still on their way back from the public server                                          |
| 14 | A change is gone after a restore                  | It was made after the backup and had not reached the public server                               |
| 15 | A change is gone after the public server was lost | It was made away and had not reached Home                                                        |
| 16 | A change to a removed calendar is not shown       | It arrived after the removal. Home keeps it, but nothing can be restored into a removed calendar |

## What has been tried

Altay has not been used by a real family yet. On a real iPhone only the profile
was tried (number 2), and no real Android phone was used. The apps for Linux ran
in a virtual machine, with an invented family.

| # | What                            | How it was tried                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| - | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | iPhone                          | Calendar, Contacts and Reminders of iOS 27.2 in the simulator of Apple, with accounts that were entered by hand. The simulator leaves out the switch for calendars, so a script set it. Also changing between Home and the public server, and an interrupted connection                                                                                                                                                                                             |
| 2 | The profile for iPhone          | Safari in the simulator loads it, and it appears in Settings. A real iPhone installed the signed profile and showed both accounts in it. **Whether these accounts then sync was not tried**, and the simulator makes no accounts from a profile. The QR code was read by another program from pictures of the page, not by the camera of an iPhone                                                                                                                  |
| 3 | Mac                             | Only with requests that were recorded from Apple apps and published by others, some of them years old. The profile was not tried on a Mac                                                                                                                                                                                                                                                                                                                           |
| 4 | DAVx5                           | Version 4.5.24 on Android 17 in the emulator, with Etar, OpenTasks and the contacts app of Android: setting up, also with **Open DAVx5** in Chromium and Firefox and with the QR code, which Binary Eye read from a picture, events and contacts, the first download of tasks, sharing, conflicts, interruptions, a restart of Altay, and changing between Home and the public server. Not tried: battery saving, older versions of Android and other calendar apps |
| 5 | Thunderbird                     | Version 153.9 on Debian 13: setting up, events, tasks and contacts, sharing, conflicts, interruptions, a restart of Altay                                                                                                                                                                                                                                                                                                                                           |
| 6 | GNOME                           | The same, with Calendar 48.1 and Evolution 3.56 on Debian 13. The Contacts app was not opened; the part of GNOME that syncs for it was tried                                                                                                                                                                                                                                                                                                                        |
| 7 | KDE                             | The same, with KDE PIM 26.12 on Arch Linux. The account was set up in the windows of KDE, and events were then changed by a small program, not in Merkuro or KOrganizer. It goes on after a restart of Altay, also after two in a row, and an event can be changed or deleted right after it was moved. The KDE of Debian 13 was not tried                                                                                                                          |
| 8 | Home and public server together | As two services, set up word by word from the install guide, on a network of its own with a firewall, two different DNS answers, long and short interruptions, lost packets, sudden power off, and a public server that was lost for good. Also with the container images. Also three times for some hours with a small rented server over the internet                                                                                                             |
| 9 | The certificate                 | Getting it over port 80, renewing it while apps were at work, and revoking it, with a stand-in for Let's Encrypt. The real one was only asked for new certificates, on the rented servers, and gave them                                                                                                                                                                                                                                                            |

If you try one of these, a report in the
[issues](https://github.com/alexindigo/altay/issues) helps, also when it works.
