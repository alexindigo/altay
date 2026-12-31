# Installing Altay

For the newest [release](https://github.com/alexindigo/altay/releases). For an
older one, read this page at its tag. The truth is in this repository:
[defaults/altay.toml](../defaults/altay.toml), the [Dockerfile](../Dockerfile)
and [deploy](../deploy).

Altay runs in one of two roles. **Home** is on a machine in your own network and
has everything. A **Facade** is optional: a small public server that keeps
phones in sync while they are away. Start with Home. Section 6 adds the Facade.

## 1. Before you start

| # | You need                                                                                        | Why                                                                                                    |
| - | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 | A Linux machine at home, x86_64 or arm64, that is always on                                     | Home keeps everything there                                                                            |
| 2 | A name such as `sync.example.com`                                                               | Apps use one name, at home and later also away                                                         |
| 3 | A certificate for that name, as two PEM files: the chain and the private key without a password | iPhones and Macs do not send a password without encryption, and refuse a certificate they do not trust |
| 4 | An entry for the name in the DNS of your home network, with the address of that machine         | Phones have to find Home                                                                               |

Home does not have to be reachable from the internet, and you should not make it
so. With a Facade you need no certificate of your own: leave number 3 out. The
certificate can come from Let's Encrypt with the DNS method, which needs no open
port. Its key can be RSA with at least 2048 bits, or EC with P-256 or P-384, in
any of the usual forms: `PRIVATE KEY`, `RSA PRIVATE KEY` or `EC PRIVATE KEY`.

## 2. Get Altay

Every release has an image and an executable, for x86_64 and arm64. The
[releases page](https://github.com/alexindigo/altay/releases) says what is new.
This finds the newest one:

```sh
tag=$(curl -fsSLo /dev/null -w '%{url_effective}' https://github.com/alexindigo/altay/releases/latest)
tag=${tag##*/}
echo "$tag"
```

It shows a version such as `v1.2.3`. Later commands use it, so run them in the
same window. For another version, write `tag=v1.2.3` instead.

### Files for Compose

For Docker or Podman with Compose, in a new folder. The image comes by itself.

```sh
mkdir altay
cd altay
for one in home certificate facade; do
  curl -fLO "https://raw.githubusercontent.com/alexindigo/altay/$tag/deploy/docker/compose.$one.yml"
done
```

### The image alone

For Docker or Podman without Compose. The second command gives the image the
short name that all later commands use.

```sh
docker pull "ghcr.io/alexindigo/altay:${tag#v}"
docker tag "ghcr.io/alexindigo/altay:${tag#v}" altay
```

### One executable

It has everything in it and needs only a Linux with glibc, such as Debian 13.

```sh
arch=$(uname -m | sed 's/^aarch64$/arm64/')
release=https://github.com/alexindigo/altay/releases/download/$tag
curl -fLO "$release/altay-linux-$arch"
curl -fLO "$release/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
```

The last line has to say `OK`.

### From the source

```sh
git clone https://github.com/alexindigo/altay
cd altay
```

- **With Compose**, use the folder `deploy/docker` of the source, and add
  `:compose.build.yml` to the line `COMPOSE_FILE` of the file `.env` in the next
  sections. `docker compose up -d --build` then builds the image.
- **The image alone:** `docker build -t altay .`
- **One executable** needs [Deno](https://deno.com) 2.9.10. It is then in
  `dist/`, with its checksum beside it:

  ```sh
  sh deploy/build-binary.sh          # for this machine
  sh deploy/build-binary.sh arm64    # or for another one: x86_64 or arm64
  ```

## 3. Start Home with Docker

The folder with the certificate must have `fullchain.pem` and `privkey.pem`,
readable for the user with the number 1000, because Altay does not run as root.

### With Compose

In the folder with the files from section 2:

```sh
cat > .env <<END
COMPOSE_FILE=compose.home.yml:compose.certificate.yml
ALTAY_VERSION=${tag#v}
ALTAY_NAME=sync.example.com
ALTAY_CERTIFICATES=/path/to/certificates
TZ=Europe/Berlin
END
docker compose up -d
docker compose logs
```

If a Facade will get the certificate, write `COMPOSE_FILE=compose.home.yml` and
leave out `ALTAY_CERTIFICATES`.

Compose reads the file `.env` in this folder each time. So run every later
command for Altay in this folder too: then it has the same settings.

### Without Compose

```sh
docker run -d --name altay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -v altay-data:/data -v /path/to/certificates:/certificates:ro \
  -e ALTAY_NAME=sync.example.com -e TZ=Europe/Berlin \
  -e ALTAY_HTTPS_CERTIFICATE=/certificates/fullchain.pem \
  -e ALTAY_HTTPS_KEY=/certificates/privkey.pem \
  altay
docker logs altay
```

### Why it is like this

| # | Choice                                      | Why                                                                                                                                         |
| - | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Port 443                                    | For apps. Another port works, but then set `ALTAY_HTTPS_PORT` to it and publish the same number: devices are told the port that Altay knows |
| 2 | Port 80                                     | For your browser in the home network. Never open it to the internet                                                                         |
| 3 | The volume `/data`                          | The database. Without it, everything is gone with the container. For a folder of your own instead, first give it to the user 1000           |
| 4 | `--restart unless-stopped`                  | Altay comes back after a restart of the machine                                                                                             |
| 5 | `--cap-drop all --cap-add net_bind_service` | Works, if you want to take all other rights away. Without `net_bind_service` the program does not start                                     |

## 4. Start Home as a service

For systemd, as root, in the folder with the executable from section 2. If you
have built it, that is `dist/`: write `arch=x86_64` or `arch=arm64` first, and
copy the two other files from `deploy/systemd` instead of loading them.

```sh
for one in altay.toml altay.service; do
  curl -fLO "https://raw.githubusercontent.com/alexindigo/altay/$tag/deploy/systemd/$one"
done
install -m 0755 "altay-linux-$arch" /usr/local/bin/altay
useradd --system --user-group --home-dir /var/lib/altay --shell /usr/sbin/nologin altay
install -d /etc/altay
install -m 0644 altay.toml /etc/altay/altay.toml
install -m 0644 altay.service /etc/systemd/system/altay.service
```

Set `name` in `/etc/altay/altay.toml`. If a Facade will get the certificate,
leave `certificate` and `key` empty: they are only for Home without a Facade.

Without a Facade, set them to your certificate files. The user `altay` must be
able to read both files, and they cannot be in a folder under `/home` or
`/root`, which the service does not see. Then:

```sh
systemctl daemon-reload
systemctl enable --now altay
journalctl -u altay
```

Altay needs a few seconds to start. If the log only says `Started`, look at it
again with the last command: the code for the next section comes after that.

## 5. The first setup

At the first start the log has a line with a code:

```text
info setup code=walnut-candle-oyster-velvet
```

Yours has other words. Capital letters, spaces and hyphens do not matter.

If it is not there yet, wait a few seconds and look again. Only someone who can
read the log can make the first admin. A restart makes a new code, and the code
is gone when there is an admin.

1. Open `https://sync.example.com` in a browser in your home network.

   If a Facade will get the certificate, there is none yet, so begin with
   `http://sync.example.com`. The web password that you choose in step 2 then
   crosses your home network without encryption, and somebody in that network
   could read it. So do this in a network that you trust. Pair the Facade
   (section 6), and go on with `https://` before you add devices. To be safe,
   change the web password then, under **Settings**.
2. Enter the code, then your name, a username and a password for these pages,
   and the name of the first calendar. An address book is made with it.
3. Under **People**, add the others in your family.
4. Under **Devices**, add each phone and computer. Every device gets its own
   password of four words, which is shown only this once. If it is lost before
   the device has connected, open the device and choose **Set up again**. If it
   is lost later, remove the device and add it again. An iPhone loads a profile
   with a QR code instead of typing, and a Mac with a button.

A device can only be added when Altay has a public name and a certificate that
is valid.

### A forgotten web password

The admin can give everybody else a new one in the pages. For the admin there is
a command, which works while Altay runs. It asks for the new password twice, and
then signs out all browsers of that person. Devices are not affected.

With Compose, in the folder with the file `.env`:

```sh
docker compose exec altay altay password anna
```

With Docker alone:

```sh
docker exec -it altay altay password anna
```

As a service:

```sh
(cd /etc/altay && runuser -u altay -- altay password anna)
```

`anna` is the username. Never write the password into the command: other users
of the machine could read it. Another program can give it as one line on the
standard input.

## 6. Add a Facade

You need a small server with a public address, such as a VPS, x86_64 or arm64,
with a clock that is right.

1. **DNS.** In the public DNS, enter the address of the server for the name
   `sync.example.com`, such as `203.0.113.7`. You need this address again in
   step 4. In your home network the same name still points at Home. Apps then
   use one name everywhere, and take the shorter way at home.
2. **Firewall.** Open these ports of the server, and nothing else for Altay:

   | # | Port | For                                                                                                      |
   | - | ---- | -------------------------------------------------------------------------------------------------------- |
   | 1 | 443  | Apps                                                                                                     |
   | 2 | 80   | The check of Let's Encrypt, at the first certificate and at each renewal. Nothing else is answered there |
   | 3 | 8443 | Home. Only the Home that you pair can use it                                                             |

   Home needs no open port. It connects to the server by itself, every 5 minutes
   and when something changes. One quiet connection of Home to port 8443 stays
   open in between, unless `ALTAY_LINK_NOTIFY` in section 10 says otherwise.
3. **Start it** with Docker and Compose, in the folder with the files from
   section 2:

   ```sh
   cat > .env <<END
   COMPOSE_FILE=compose.facade.yml
   ALTAY_VERSION=${tag#v}
   ALTAY_NAME=sync.example.com
   TZ=Europe/Berlin
   END
   docker compose up -d
   docker compose logs
   ```

   Or as a service, as in section 4, with `role = "facade"` and the `name` in
   `/etc/altay/altay.toml`, and without the certificate files.
4. **Pair it.** The log of the Facade (`docker compose logs`, or
   `journalctl -u altay`) has a line `info pairing code=...` with a long code.
   If it is not there yet, wait a few seconds and look again. In the pages of
   Home, open the menu under your name, then **Public server** and **Pair a
   public server**, and enter two things:

   | # | Field                        | What                                                                                           |
   | - | ---------------------------- | ---------------------------------------------------------------------------------------------- |
   | 1 | Pairing code                 | The whole code after `code=`. It works once, for 15 minutes. For a new one, restart the Facade |
   | 2 | Address of the public server | The address from step 1, such as `203.0.113.7`, without a port                                 |

   Do not enter `sync.example.com` as the address: at home that name leads to
   Home, so Home would connect to itself. Another name is fine if it leads to
   the server from everywhere, such as the one that the provider gave it. For an
   IPv6 address, a Facade that runs as a service needs `bind = "::"` under
   `[link]` in its `altay.toml`.

   Afterwards the log of the Facade says `paired`, and then `link-up`. If the
   pages say that the public server does not answer, look at the address, at
   port 8443 in the firewall of the server and of its provider, and whether
   Altay runs there.
5. **Wait for the certificate.** Home asks the Facade for one, and both use it.
   By pairing you accept the terms of Let's Encrypt. When the pages say that the
   certificate is ready, open them with `https://` and add your devices. If it
   does not come, the pages and the log of the Facade say why.

The calendars and contacts on the disk of the Facade are encrypted, and it can
open the data of a person only while one of their devices is asking. Do not make
backups of the Facade: if it is lost, pair a new one. Changes that Home had not
received are then lost.

### When the server gets another address

1. In the public DNS, enter the new address for `sync.example.com`.
2. In the pages of Home, open **Public server** and choose **Change** beside the
   address. Enter the new one.

This is for a server that still has its data: the pairing stays. A wrong address
does no harm, because Home knows the Facade by its key and sends nothing to
another one. Until the address is right, both servers go on alone. If you have
set up a new server instead, remove the old one in the pages and pair the new
one.

### End the pairing

In the pages of Home, remove the public server. The Facade does not hear of
that. To use it again, or before you give the server back, remove what it has:

With Compose, in the folder with the file `.env`:

```sh
docker compose stop
docker compose run --rm altay unpair --yes
docker compose up -d
```

As a service:

```sh
systemctl stop altay
(cd /etc/altay && runuser -u altay -- altay unpair --yes)
systemctl start altay
```

It then starts as a new Facade, with a new code in its log. Changes that Home
had not received are gone. Altay never removes the data of a Home this way. If
it cannot read what is there, it keeps it as `before-unpair-<time>.sqlite` and
says so.

A new Facade always gets a new key for HTTPS. Phones at home use the old
certificate until the new one is there. Then Home has the old one revoked.

### If somebody may have had access to the Facade

1. Turn that server off. While the public name points at it, it could get a new
   certificate.
2. In the pages of Home, remove the public server and choose **Somebody may have
   had access to it**. Home then has the certificate revoked at once and gives
   every calendar and address book a new key. If something of that fails, Home
   tries again until it has worked, also after a restart. While a calendar or
   address book has no new key yet, the overview says so. Phones at home may not
   connect until there is a new certificate.
3. Pair a new Facade on a clean server.
4. Remove each device and add it again: the running server could see their
   passwords. Home cannot do this for you.

What was on the old server by then stays readable for whoever took it.

## 7. Where things are

| # | What                                                            | Docker                                       | Service                               |
| - | --------------------------------------------------------------- | -------------------------------------------- | ------------------------------------- |
| 1 | Database                                                        | `/data/altay.sqlite`                         | `/var/lib/altay/altay.sqlite`         |
| 2 | Space kept free, so that deletions work on a full disk (16 MiB) | `/data/altay.sqlite-reserve`                 | `/var/lib/altay/altay.sqlite-reserve` |
| 3 | Settings                                                        | Environment variables, or `/data/altay.toml` | `/etc/altay/altay.toml`               |
| 4 | Certificate files of your own                                   | Where you put them. They are not in a backup | The same                              |

Altay reads certificate files again every 10 minutes, so a renewal needs no
restart. The certificate of a Facade is in the database, and renews itself.

## 8. Backup and restore

Only Home has backups.

A backup is one file, made while Altay runs. It has the keys and the calendars
of the whole family in it, not encrypted. Keep it as safe as the machine itself.
Do not copy `altay.sqlite` of a running Altay instead.

With Compose, in the folder with the file `.env`: into the volume, then out of
it.

```sh
docker compose exec altay altay backup /data/backup-1.sqlite
docker compose cp altay:/data/backup-1.sqlite .
```

With Docker alone:

```sh
docker exec altay altay backup /data/backup-1.sqlite
docker cp altay:/data/backup-1.sqlite .
```

As a service, in the folder of the settings and as the user `altay`:

```sh
(cd /etc/altay && runuser -u altay -- altay backup /var/lib/altay/backup-1.sqlite)
```

**Then keep a copy on another machine.** What is only in the volume or in
`/var/lib/altay` is lost together with it. An existing file is never replaced,
so use a new name each time. A file that ends in `.unfinished` is from a backup
that was interrupted: remove it.

### Restore

Altay has to be stopped. With Compose, in the folder with the file `.env`:

```sh
docker compose stop
docker compose run --rm altay restore /data/backup-1.sqlite
docker compose up -d
```

With Docker alone:

```sh
docker stop altay
docker run --rm -v altay-data:/data altay restore /data/backup-1.sqlite
docker start altay
```

As a service:

```sh
systemctl stop altay
(cd /etc/altay && runuser -u altay -- altay restore /var/lib/altay/backup-1.sqlite)
systemctl start altay
```

The data from before is kept beside the database as
`before-restore-<time>.sqlite`. Remove it when you do not need it any more. If a
restore fails or is interrupted, the data from before is still in use.

**After every restore, check the list of devices and who can see what:** changes
from after the backup are not in it, so a device that you had removed since then
is back. With a Facade, Home gets back the calendars and contacts that crossed,
but not edits that were listed as not applied after the backup.

If you put back a copy of the database or a snapshot of the whole machine
instead, and the Facade knows of later changes, Home asks **Did you restore
Home?** on its overview, and exchanges nothing with the Facade until you answer.
If the snapshot has the memory of the machine in it, restart Altay right after
putting it back: until then, new edits may never reach the other server.

### Get back what was deleted

Without a Facade, a restore brings back everything that is in the backup. With a
Facade it does not bring back what was deleted since then: the Facade still
knows the deletions and sends them again.

- **One event, task or contact** needs no restore. Open its history in the pages
  of Home, under **Conflicts and history**, and restore the version from before.
- **A whole calendar, or many events**, need the backup and a Facade that has
  forgotten its Home. What only the Facade has is lost then, and so is every
  change since the backup:

  1. End the pairing on the Facade with `altay unpair --yes`, as in section 6.
  2. Restore the backup at home, as above.
  3. In the pages of Home, remove the public server. The backup still has the
     old one.
  4. Pair again, with the new code from the log of the Facade.

### Restore on another machine

Install Altay there first, as in section 3 or 4. Then bring the file to the
place where Altay can read it, and go on as above. With Compose, with the file
in the folder with the file `.env`:

```sh
docker compose run --rm --user 0 --entrypoint install -v "$PWD":/backup:ro altay \
  -o 1000 -g 1000 -m 600 /backup/backup-1.sqlite /data/backup-1.sqlite
```

With Docker alone, in the folder with the file:

```sh
docker run --rm --user 0 --entrypoint install \
  -v altay-data:/data -v "$PWD":/backup:ro altay \
  -o 1000 -g 1000 -m 600 /backup/backup-1.sqlite /data/backup-1.sqlite
```

As a service, in the folder with the file:

```sh
install -o altay -g altay -m 600 backup-1.sqlite /var/lib/altay/backup-1.sqlite
```

## 9. Health

`altay health` asks the Altay on the same machine and ends with 0 when it
answers and can read its database. The image does this every 30 seconds. From
elsewhere in the home network, `http://<name>/health` answers `ok`.

## 10. Settings

Few settings are in files or variables. Everything else is stored in the
database. [defaults/altay.toml](../defaults/altay.toml) explains all of them. A
variable wins over the file `altay.toml`, which Altay reads from the folder
where it starts, or from the path in `ALTAY_CONFIG`.

| #  | Variable                                     | Meaning                                                         | Default                                             |
| -- | -------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| 1  | `ALTAY_ROLE`                                 | `home` or `facade`                                              | `home`                                              |
| 2  | `ALTAY_DATA`                                 | Folder of the database                                          | `data`, in the image `/data`                        |
| 3  | `ALTAY_NAME`                                 | The name that apps use                                          | None. No device can be added without it             |
| 4  | `ALTAY_HTTPS_BIND`, `ALTAY_HTTPS_PORT`       | Address and port for apps. `::` is IPv4 and IPv6                | `0.0.0.0`, `443`                                    |
| 5  | `ALTAY_HTTPS_CERTIFICATE`, `ALTAY_HTTPS_KEY` | The certificate files                                           | None                                                |
| 6  | `ALTAY_HTTP_BIND`, `ALTAY_HTTP_PORT`         | Address and port for the browser                                | `0.0.0.0`, `80`                                     |
| 7  | `ALTAY_LINK_BIND`, `ALTAY_LINK_PORT`         | Facade only: where Home connects                                | `0.0.0.0`, `8443`                                   |
| 8  | `ALTAY_LINK_NOTIFY`                          | Home only: `stream` or `poll`, see below                        | `stream`                                            |
| 9  | `ALTAY_LOG_LEVEL`                            | `error`, `warning`, `info` or `debug`                           | `info`                                              |
| 10 | `ALTAY_INSTALLATION`                         | `compose`, `docker` or `service`: which commands the pages show | Set by the image, the Compose files and the service |

A wrong or unknown setting stops the start, and the log names all of them at
once. The log never has names of people, calendars or files, and no passwords.
The codes of the first setup and of the pairing are the only secrets in it.

Home checks in with the Facade every 5 minutes, and at once when something
changes at home. In between, one quiet connection stays open, on which the
Facade only says that something is new. Then Home checks in about a second
later, so a change made away gets home at once. With `ALTAY_LINK_NOTIFY=poll`
there is no such connection, and that change waits for the next check. So does
the page that shows when a new phone has signed in away from home. Nothing else
depends on it: when it breaks, Home makes it again, and the checks go on.

Both logs say `link-up` when that works, and `link-down` when it no longer does:
once for each outage, and not at every try. `link-up` then says with `after` how
long it took. With the level `debug`, Home also says `link-checked` after each
check, and `wake-signal` when the quiet connection opens or closes.

| # | Log of | `link-down` says                                                                                                       |
| - | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| 1 | Home   | Which call failed (`call`; `connect` is the way there), how long Home waited (`waited`) and how it ended (`end`)       |
| 2 | Facade | After 11 minutes without a check: how long nothing came (`waited`), and whether Home at least still said hello (`end`) |

For example, `a connection was made, but nothing came back on it` means that
something between the two machines, such as a router or a firewall, let the
connection begin and then lost what was sent. Altay goes on trying by itself:
after 5 seconds, 15 seconds, a minute, and then every 5 minutes.

`wake-signal state=away` in the log of Home means that this line loses
connections while the quiet one is open. Home then does without it and tries it
again about every hour. Nothing is lost, but a change made away can take up to 5
minutes to get home. If the line is always like that, `ALTAY_LINK_NOTIFY=poll`
ends the tries.

The log of a Facade also says `paired` when a Home was paired.
`certificate-ready` means that it has a certificate. When it cannot get or renew
one, it says `certificate-failed` with the reason, once and not at every try,
and `validUntil` if an older certificate still works. It tries again by itself,
normally within a day.

`collection-without-properties` should never come. A calendar or address book
has lost its name, and apps get 503 for it until it has one again, so that they
keep what they have. The overview of Home then says which one, and where to give
it a name. If only the log of the Facade says it, save the name of each calendar
and address book once more in the pages. The Facade gets them all again then.

`profile-not-signed` means that an iPhone or a Mac got a profile without the
signature of Altay. It works all the same, only with a warning. The reason is
said once: `other-name` is a certificate for another name, `not-linked` a file
whose certificates do not belong together in this order, and `key-kind` a key
that phones do not know, such as Ed25519.

## 11. Known limits

- Over plain HTTP, calendars and contacts are refused with 403 and an
  explanation. That is on purpose.
- Opened with `http://`, the pages send passwords through your home network
  without encryption, also the password of a new device. So set up HTTPS first,
  then open the pages with `https://` before you add devices.
- The way to the certificate was tested only with a stand-in for Let's Encrypt.
- If someone changes an event elsewhere, and you then edit and move it on a
  phone that has just come home or has not refreshed since a restart of Altay,
  the phone can drop the edit that you made together with the move. Home keeps
  it under Conflicts, where you can restore it.
- An iPhone that moves an event writes its own copy of it. If that copy is from
  before a change that Altay got before its last restart, or from the other
  server, the change is undone. It stays in the history of the event.
- During an outage between Home and Facade, a phone that has seen something
  newer on one of them waits with its refresh on the other. It can still send
  changes.
- After each restart of Altay, every app lists its calendars once in full. It
  does not download unchanged items.
- When a device or a browser was last seen is written to the disk only with the
  next change that somebody makes, or when Altay is stopped. After a power cut
  the pages can show an earlier time, until the device comes again. Only the
  first connection of a device is written at once, so a device that is in use
  never looks as if it had never connected. If the disk of Home is full, a new
  device cannot connect until there is room.
- Device passwords are four words, so checking one is slow on purpose: about a
  third of a second or more, and 64 MiB of memory. Altay does it once for each
  device after a restart, and again when a device was away for more than a day.
  If many come at once, for example when strangers try passwords at the public
  server, a new device may have to wait. Its app gets 503 then, not "wrong
  password", and tries again.
- One data folder is for one running Altay. A second one does not start.
- Do not put Altay behind a proxy that ends HTTPS: the proxy would see the
  passwords, and Altay could not tell apps apart by their address.

## 12. Updating

1. Read on the [releases page](https://github.com/alexindigo/altay/releases)
   what is new. It also says if you have to change something yourself.
2. Make a backup of Home, and copy it to another machine (section 8).
3. With a Facade, update the Facade first, and then Home. If the two versions do
   not understand each other, the pages say so, and Home stops checking in until
   it is started again. Both go on alone meanwhile.

First find the newest version, with the first commands of section 2. With
Compose, for Home and for a Facade, then in the folder with the file `.env`:

```sh
sed -i "s/^ALTAY_VERSION=.*/ALTAY_VERSION=${tag#v}/" .env
docker compose up -d
```

With Docker alone, get the new image as in section 2. Then:

```sh
docker stop altay
docker rm altay
```

and start it again with the same `docker run` as in section 3. The data stays in
the volume `altay-data`.

As a service, get the new executable as in section 2. Then, in the same folder:

```sh
install -m 0755 "altay-linux-$arch" /usr/local/bin/altay
systemctl restart altay
```

From the source, get the new one with `git pull` and build it as before. With
Compose, that is `docker compose up -d --build`.

The page **About Altay**, under **Settings**, shows the version of Home.
`altay --version` shows it everywhere.

Never use `docker compose down --volumes` or `docker volume rm altay-data`: they
remove the calendars and contacts of everybody.

### Going back

A newer Altay adapts the database at its first start, if it has to. An older one
then cannot open it: it ends with `newer-data` in the log and changes nothing.
So going back needs the backup from before the update. **What was changed since
then is lost**, also what a Facade has, because it has to go back too. Section 8
says what to look at after a restore.

With Compose, with the older version instead of `1.2.3`:

```sh
docker compose stop
sed -i "s/^ALTAY_VERSION=.*/ALTAY_VERSION=1.2.3/" .env
docker compose run --rm altay restore /data/backup-1.sqlite
docker compose up -d
```

If Compose builds the image from the source, `ALTAY_VERSION` changes nothing.
Instead of the line with `sed`, get the older source and build it:

```sh
git checkout v1.2.3
docker compose build
```

With Docker alone, write `tag=v1.2.3` and get that image as in section 2. Then:

```sh
docker stop altay
docker rm altay
docker run --rm -v altay-data:/data altay restore /data/backup-1.sqlite
```

and start it again with the same `docker run` as in section 3.

As a service, write `tag=v1.2.3` and get that executable as in section 2. Then,
in the same folder:

```sh
systemctl stop altay
install -m 0755 "altay-linux-$arch" /usr/local/bin/altay
(cd /etc/altay && runuser -u altay -- altay restore /var/lib/altay/backup-1.sqlite)
systemctl start altay
```

**A Facade has no backup.** Go back to the older version there too, end its
pairing (section 6), remove the public server in the pages of Home, and pair it
again. What only the Facade had is lost then.
