# Changelog

## Unreleased

The first version of Altay: a calendar and contacts server for a family, on a
machine you own.

- **Calendars, tasks and contacts** for the apps you have: Apple Calendar,
  Contacts and Reminders, DAVx5 on Android, Thunderbird, GNOME and KDE.
- **Sharing** in the family: each calendar and address book is private, or
  others may view or change it.
- **A password of its own for every device**, four words long. A lost phone is
  removed without touching the others. An iPhone gets its profile by QR code.
- **Home and Facade:** Home runs in your own network. An optional small public
  server, the Facade, keeps phones in sync while they are away. Your router
  needs no open port, and the Facade stores calendars and contacts encrypted.
- **History:** older versions can be restored for at least 180 days. When the
  same event was changed on both sides, both versions are kept for you to
  choose.
- **HTTPS certificates** from Let's Encrypt when there is a Facade, or your own.
- **Backup** with one command, while Altay runs.
- For Linux on x86_64 and arm64, as an image or as one executable.

Not yet tried with real phones, and the certificate not yet with the real Let's
Encrypt.
[What has been tried](https://github.com/alexindigo/altay/blob/master/docs/GUIDE.md#what-has-been-tried)
says exactly what.
