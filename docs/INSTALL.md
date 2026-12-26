# Installing Altay

For version 0.0.0, which is not released. There are no finished downloads or
images yet: you build Altay from the source. The truth is in this repository:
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
port.

## 2. Build

### Docker or Podman

```sh
git clone https://github.com/alexindigo/altay
cd altay
docker build -t altay .
```

### One executable

Needs [Deno](https://deno.com) 2.9.10. The result has everything in it and needs
only a Linux with glibc, such as Debian 13.

```sh
sh deploy/build-binary.sh          # for this machine
sh deploy/build-binary.sh arm64    # or for another one: x86_64 or arm64
```

It is in `dist/`, with its checksum beside it.

## 3. Start Home with Docker

The folder with the certificate must have `fullchain.pem` and `privkey.pem`,
readable for the user with the number 1000, because Altay does not run as root.

```sh
cd deploy/docker
export ALTAY_NAME=sync.example.com ALTAY_CERTIFICATES=/path/to/certificates TZ=Europe/Berlin
docker compose -f compose.home.yml -f compose.certificate.yml up -d
docker compose -f compose.home.yml logs
```

If a Facade will get the certificate, leave out `compose.certificate.yml` and
`ALTAY_CERTIFICATES`.

The same without Compose:

```sh
docker run -d --name altay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -v altay-data:/data -v /path/to/certificates:/certificates:ro \
  -e ALTAY_NAME=sync.example.com -e TZ=Europe/Berlin \
  -e ALTAY_HTTPS_CERTIFICATE=/certificates/fullchain.pem \
  -e ALTAY_HTTPS_KEY=/certificates/privkey.pem \
  altay
```

| # | Choice                                      | Why                                                                                                                                         |
| - | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Port 443                                    | For apps. Another port works, but then set `ALTAY_HTTPS_PORT` to it and publish the same number: devices are told the port that Altay knows |
| 2 | Port 80                                     | For your browser in the home network. Never open it to the internet                                                                         |
| 3 | The volume `/data`                          | The database. Without it, everything is gone with the container. For a folder of your own instead, first give it to the user 1000           |
| 4 | `--restart unless-stopped`                  | Altay comes back after a restart of the machine                                                                                             |
| 5 | `--cap-drop all --cap-add net_bind_service` | Works, if you want to take all other rights away. Without `net_bind_service` the program does not start                                     |

## 4. Start Home as a service

For systemd, as root, with the executable from section 2:

```sh
install -m 0755 dist/altay-linux-x86_64 /usr/local/bin/altay
useradd --system --user-group --home-dir /var/lib/altay --shell /usr/sbin/nologin altay
install -d /etc/altay
install -m 0644 deploy/systemd/altay.toml /etc/altay/altay.toml
install -m 0644 deploy/systemd/altay.service /etc/systemd/system/altay.service
```

Set `name`, `certificate` and `key` in `/etc/altay/altay.toml`. The user `altay`
must be able to read both files, and they cannot be under `/home` or `/root`,
which the service does not see. Then:

```sh
systemctl daemon-reload
systemctl enable --now altay
journalctl -u altay
```

## 5. The first setup

At the first start the log has a line with a code:

```text
info setup code=xxxx-xxxx-xxxx-xxxx
```

Only someone who can read the log can make the first admin. A restart makes a
new code, and the code is gone when there is an admin.

1. Open `https://sync.example.com` in a browser in your home network. If a
   Facade will get the certificate, there is none yet: begin with `http://`,
   pair the Facade (section 6), and go on with `https://` before you add
   devices.
2. Enter the code, then your name, a username and a password for these pages,
   and the name of the first calendar. An address book is made with it.
3. Under **People**, add the others in your family.
4. Under **Devices**, add each phone and computer. Every device gets its own
   password, which is shown only this once. If it is lost, add the device again.
   An iPhone or a Mac can load a profile instead of typing.

A device can only be added when Altay has a public name and a certificate that
is valid.

## 6. Add a Facade

You need a small server with a public address, such as a VPS, x86_64 or arm64,
with a clock that is right.

1. **DNS.** In the public DNS, point the name `sync.example.com` at the server.
   In your home network the same name still points at Home. Apps then use one
   name everywhere, and take the shorter way at home.
2. **Firewall.** Open these ports of the server, and nothing else for Altay:

   | # | Port | For                                                                                                      |
   | - | ---- | -------------------------------------------------------------------------------------------------------- |
   | 1 | 443  | Apps                                                                                                     |
   | 2 | 80   | The check of Let's Encrypt, at the first certificate and at each renewal. Nothing else is answered there |
   | 3 | 8443 | Home. Only the Home that you pair can use it                                                             |

   Home needs no open port. It connects to the server by itself.
3. **Start it** with Docker:

   ```sh
   cd deploy/docker
   export ALTAY_NAME=sync.example.com TZ=Europe/Berlin
   docker compose -f compose.facade.yml up -d
   docker compose -f compose.facade.yml logs
   ```

   Or as a service, as in section 4, with `role = "facade"` and the `name` in
   `/etc/altay/altay.toml`, and without the certificate files.
4. **Pair it.** The log of the Facade has a line `info pairing code=...` with a
   long code. Copy the whole code. In the pages of Home, open **Public server**
   and enter it. The code works once, for 15 minutes. For a new one, restart the
   Facade.
5. **Wait for the certificate.** Home asks the Facade for one, and both use it.
   By pairing you accept the terms of Let's Encrypt. When the pages say that the
   certificate is ready, open them with `https://` and add your devices.

The calendars and contacts on the disk of the Facade are encrypted, and it can
open the data of a person only while one of their devices is asking. Do not make
backups of the Facade: if it is lost, pair a new one. Changes that Home had not
received are then lost.

### End the pairing

In the pages of Home, remove the public server. The Facade does not hear of
that. To use it again, or before you give the server back, remove what it has:

```sh
# Docker, in the folder deploy/docker
docker compose -f compose.facade.yml stop
docker compose -f compose.facade.yml run --rm altay unpair --yes
docker compose -f compose.facade.yml up -d

# Service
systemctl stop altay
cd /etc/altay && runuser -u altay -- altay unpair --yes
systemctl start altay
```

It then starts as a new Facade, with a new code in its log.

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

```sh
# Docker: into the volume, then out of it
docker exec altay altay backup /data/backup-1.sqlite
docker cp altay:/data/backup-1.sqlite .

# Service: in the folder of the settings, as the user altay
cd /etc/altay && runuser -u altay -- altay backup /var/lib/altay/backup-1.sqlite
```

An existing file is never replaced, so use a new name each time.

A restore needs a stopped Altay:

```sh
# Docker
docker stop altay
docker run --rm -v altay-data:/data altay restore /data/backup-1.sqlite
docker start altay

# Service
systemctl stop altay
cd /etc/altay && runuser -u altay -- altay restore /var/lib/altay/backup-1.sqlite
systemctl start altay
```

The data from before is kept beside the database as
`before-restore-<time>.sqlite`. Remove it when you do not need it any more.
**After every restore, check the list of devices and who can see what:** changes
from after the backup are not in it, so a device that you had removed since then
is back. With a Facade, Home gets back the calendars and contacts that crossed,
but not edits that were listed as not applied after the backup.

## 9. Health

`altay health` asks the Altay on the same machine and ends with 0 when it
answers and can read its database. The image does this every 30 seconds. From
elsewhere in the home network, `http://<name>/health` answers `ok`.

## 10. Settings

Few settings are in files or variables. Everything else is stored in the
database. [defaults/altay.toml](../defaults/altay.toml) explains all of them. A
variable wins over the file `altay.toml`, which Altay reads from the folder
where it starts, or from the path in `ALTAY_CONFIG`.

| # | Variable                                     | Meaning                                          | Default                                 |
| - | -------------------------------------------- | ------------------------------------------------ | --------------------------------------- |
| 1 | `ALTAY_ROLE`                                 | `home` or `facade`                               | `home`                                  |
| 2 | `ALTAY_DATA`                                 | Folder of the database                           | `data`, in the image `/data`            |
| 3 | `ALTAY_NAME`                                 | The name that apps use                           | None. No device can be added without it |
| 4 | `ALTAY_HTTPS_BIND`, `ALTAY_HTTPS_PORT`       | Address and port for apps. `::` is IPv4 and IPv6 | `0.0.0.0`, `443`                        |
| 5 | `ALTAY_HTTPS_CERTIFICATE`, `ALTAY_HTTPS_KEY` | The certificate files                            | None                                    |
| 6 | `ALTAY_HTTP_BIND`, `ALTAY_HTTP_PORT`         | Address and port for the browser                 | `0.0.0.0`, `80`                         |
| 7 | `ALTAY_LINK_BIND`, `ALTAY_LINK_PORT`         | Facade only: where Home connects                 | `0.0.0.0`, `8443`                       |
| 8 | `ALTAY_LOG_LEVEL`                            | `error`, `warning`, `info` or `debug`            | `info`                                  |

A wrong or unknown setting stops the start, and the log names all of them at
once. The log never has names of people, calendars or files, and no passwords.
The codes of the first setup and of the pairing are the only secrets in it.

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
- One data folder is for one running Altay. A second one does not start.
- Do not put Altay behind a proxy that ends HTTPS: the proxy would see the
  passwords, and Altay could not tell apps apart by their address.

## 12. Updating

Make a backup first. Then build the new version as in section 2, and:

```sh
docker compose -f compose.home.yml up -d --build                  # Docker with Compose
install -m 0755 dist/altay-linux-x86_64 /usr/local/bin/altay && systemctl restart altay   # service
```

The database is adapted at the first start. An older Altay cannot open it
afterwards, so going back needs the backup.
