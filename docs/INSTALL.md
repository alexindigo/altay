# Installing Altay

For version 0.0.0, which is not released. There are no finished downloads or
images yet: you build Altay from the source. The truth is in this repository:
[defaults/altay.toml](../defaults/altay.toml), the [Dockerfile](../Dockerfile)
and [deploy](../deploy).

**What works now:** the role Home, with calendars and contacts over HTTPS,
backup and restore. **What does not:** the role Facade (Altay refuses to start
with it), and the web pages. Until there are pages, the first setup goes through
the web API.

## 1. Before you start

| # | You need                                                                                        | Why                                                                                                    |
| - | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 | A Linux machine at home, x86_64 or arm64, that is always on                                     | Home keeps everything there                                                                            |
| 2 | A name such as `sync.example.com`                                                               | Apps use one name, at home and later also away                                                         |
| 3 | A certificate for that name, as two PEM files: the chain and the private key without a password | iPhones and Macs do not send a password without encryption, and refuse a certificate they do not trust |
| 4 | An entry for the name in the DNS of your home network, with the address of that machine         | Phones have to find Home                                                                               |

Home does not have to be reachable from the internet, and you should not make it
so. The certificate can come from Let's Encrypt with the DNS method, which needs
no open port.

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
docker compose -f compose.home.yml up -d
docker compose -f compose.home.yml logs
```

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
new code, and the code is gone when there is an admin. Until the web pages are
there, use the web API from a machine in your home network:

```sh
url=http://sync.example.com
curl -c cookies.txt -H "Origin: $url" -H 'Content-Type: application/json' "$url/api/v1/setup" -d '{
  "code": "xxxx-xxxx-xxxx-xxxx",
  "person": { "name": "Anna", "username": "anna", "password": "<a long password for the pages>" },
  "calendar": { "name": "Family", "color": "#2f7d6b" }
}'
```

The answer has the `id` of the person. Add a device with it. `kind` is `iphone`,
`mac`, `davx5` or `thunderbird`:

```sh
curl -b cookies.txt -H "Origin: $url" -H 'Content-Type: application/json' "$url/api/v1/devices" -d '{
  "person": "<id>", "kind": "davx5"
}'
```

The answer has the server and the password for the app. The password is shown
only this once: every device gets its own, and a lost one is replaced by adding
the device again. Remove `cookies.txt` afterwards.

## 6. Where things are

| # | What                                                            | Docker                                       | Service                               |
| - | --------------------------------------------------------------- | -------------------------------------------- | ------------------------------------- |
| 1 | Database                                                        | `/data/altay.sqlite`                         | `/var/lib/altay/altay.sqlite`         |
| 2 | Space kept free, so that deletions work on a full disk (16 MiB) | `/data/altay.sqlite-reserve`                 | `/var/lib/altay/altay.sqlite-reserve` |
| 3 | Settings                                                        | Environment variables, or `/data/altay.toml` | `/etc/altay/altay.toml`               |
| 4 | Certificate files                                               | Where you put them. They are not in a backup | The same                              |

Altay reads the certificate files again every 10 minutes, so a renewal needs no
restart.

## 7. Backup and restore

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
is back.

## 8. Health

`altay health` asks the Altay on the same machine and ends with 0 when it
answers and can read its database. The image does this every 30 seconds. From
elsewhere in the home network, `http://<name>/health` answers `ok`.

## 9. Settings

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
| 7 | `ALTAY_LOG_LEVEL`                            | `error`, `warning`, `info` or `debug`            | `info`                                  |

A wrong or unknown setting stops the start, and the log names all of them at
once. The log never has names of people, calendars or files, and no passwords.
The code of the first setup is the only secret in it.

## 10. Known limits

- Over plain HTTP, calendars and contacts are refused with 403 and an
  explanation. That is on purpose.
- After each restart of Altay, every app lists its calendars once in full. It
  does not download unchanged items.
- One data folder is for one running Altay. A second one does not start.
- Do not put Altay behind a proxy that ends HTTPS: the proxy would see the
  passwords, and Altay could not tell apps apart by their address.

## 11. Updating

Make a backup first. Then build the new version as in section 2, and:

```sh
docker compose -f compose.home.yml up -d --build                  # Docker with Compose
install -m 0755 dist/altay-linux-x86_64 /usr/local/bin/altay && systemctl restart altay   # service
```

The database is adapted at the first start. An older Altay cannot open it
afterwards, so going back needs the backup.
