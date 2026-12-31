# Altay

A calendar and contacts server for a family, on a machine you own. Everybody
goes on using the apps they have: Apple Calendar and Contacts, DAVx5 on Android,
Thunderbird, and other apps that speak CalDAV and CardDAV.

**Status:** new. [Installing Altay](docs/INSTALL.md) has the ways to get it. So
far it has been tried with an iPhone simulator, an Android emulator,
Thunderbird, GNOME and KDE. On a real iPhone the profile was installed, but
syncing was not tried there yet. The [guide](docs/GUIDE.md#what-has-been-tried)
says exactly what.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.webp">
  <img alt="The overview: Home and the public server are in sync, three devices were here today" src="docs/screenshots/overview-light.webp">
</picture>

## Home and Facade

Altay is one program with two roles.

- **Home** runs in your own network and has everything: calendars, tasks,
  contacts, people, devices, history, and the web pages where you manage them.
- **Facade** is optional. It runs on a small public server and keeps phones in
  sync while they are away. The web pages call it the "public server".

```text
      at home                                     away from home

  phones, computers                                   phones
         |                                              |
         | HTTPS                                        | HTTPS
         v                                              v
     +--------+       Home checks in regularly      +--------+
     |  Home  | ----------------------------------> | Facade |
     +--------+     changes go in both directions   +--------+
   on your machine                               on a public server
```

Apps use one name everywhere, such as `sync.example.com`. In your network it
leads to Home, elsewhere to the Facade. Nothing connects from outside into your
home, so your router needs no open port.

Home checks in with the Facade every 5 minutes, and at once when something
changes on either side. When it cannot reach it, both go on working and accept
changes. Afterwards they exchange them. If the same event was changed on both
sides, the later change is shown, and the other one is kept for you to look at.

## What it does

- Calendars, task lists and address books, private or shared with others in the
  family, to view or to change.
- A password of its own for every device, of four words. A lost phone is removed
  without touching the others.
- A ready-made profile for iPhone and Mac.
- History: older versions of an event, a task or a contact can be restored for
  at least 180 days. For the version that lost a conflict, you set the time.
- Conflicts, and changes that an app dropped, are listed with a button to
  restore them.
- Certificates from Let's Encrypt, when there is a Facade.
- Backup with one command, while it runs.

## What it does not do

- It has no calendar to look at in the browser. The web pages are for managing.
- It does not send invitations by email, and does not tell others when you are
  free.
- It does not store subscribed calendars, and has no page to import files.
- It does not combine two changes of one event. One version is shown as a whole.
- It works with one Facade, not with several.
- It is not encrypted from end to end. See the next section.

## What is encrypted, and what is not

Apps reach Altay only over HTTPS. The Facade stores your calendars and contacts
encrypted, and opens them while a phone syncs there. So the public server sees
the data of a phone during that time: choose one that only you use, or run only
Home.

Home and its backups are not encrypted, so keep them where only you can open
them. The guide has
[the details](docs/GUIDE.md#what-is-encrypted-and-what-is-not).

## Screenshots

The family in these pictures is invented.

Who may see and change a calendar:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/sharing-dark.webp">
  <img alt="A shared calendar with its owner, one person who can change it and one who can view it" src="docs/screenshots/sharing-light.webp">
</picture>

Two changes of one event:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/conflict-dark.webp">
  <img alt="A conflict: the version shown now at 5 PM beside the other one at 4 PM, each with a button" src="docs/screenshots/conflict-light.webp">
</picture>

Connecting an iPhone:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/iphone-dark.webp">
  <img alt="The steps for connecting an iPhone, with a QR code that leads it to its profile" src="docs/screenshots/iphone-light.webp">
</picture>

## Guides

- [Installing Altay](docs/INSTALL.md): Home, Facade, backup and updates.
- [Using Altay](docs/GUIDE.md): people, devices, sharing, conflicts, and what to
  do when something goes wrong.

## Building from source

Altay runs on Linux, x86_64 and arm64.
[INSTALL.md](docs/INSTALL.md#from-the-source) has the commands for an image and
for one executable.

To work on it you need [Deno](https://deno.com) 2.9.10:

```sh
deno task check    # format, lint and types
deno task test
```

To look at the web pages with an invented family:

```sh
cd web
deno install --frozen
deno task build
deno task dev      # then open http://127.0.0.1:8420/dev/
```

## License

[AGPL-3.0-or-later](LICENSE)

The words of device passwords are the [long word list](https://www.eff.org/dice)
of the Electronic Frontier Foundation, licensed under
[CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/). Hyphens inside
words were removed.
