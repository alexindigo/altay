// What to type on the home machine for a backup and a restore. The same as in docs/INSTALL.md, and a test checks that.
import type { Installation } from '../../../src/admin/types.ts';

type Commands = { where: string; backup: string; restore: string };

const COMMANDS: Record<Installation, Commands> = {
  compose: {
    where: 'With Docker Compose, in the folder with the file .env',
    backup: `docker compose exec altay altay backup /data/backup-1.sqlite
docker compose cp altay:/data/backup-1.sqlite .`,
    restore: `docker compose stop
docker compose run --rm altay restore /data/backup-1.sqlite
docker compose up -d`,
  },
  docker: {
    where: 'With Docker alone',
    backup: `docker exec altay altay backup /data/backup-1.sqlite
docker cp altay:/data/backup-1.sqlite .`,
    restore: `docker stop altay
docker run --rm -v altay-data:/data altay restore /data/backup-1.sqlite
docker start altay`,
  },
  service: {
    where: 'As a service',
    backup:
      '(cd /etc/altay && runuser -u altay -- altay backup /var/lib/altay/backup-1.sqlite)',
    restore: `systemctl stop altay
(cd /etc/altay && runuser -u altay -- altay restore /var/lib/altay/backup-1.sqlite)
systemctl start altay`,
  },
};

/** All of them when Altay does not know how it was installed. */
export function commandsFor(installation: Installation | null): Commands[] {
  return installation === null
    ? Object.values(COMMANDS)
    : [COMMANDS[installation]];
}
