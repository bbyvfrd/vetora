#!/usr/bin/env bash
# How the DigitalOcean resources for one environment are created (spec 0001, "Infrastructure as a script").
# The console is for reading; every change goes through here so it can be repeated for production.
#
# Status: written with the scaffold, NOT YET RUN. Run it step by step the first time, from your laptop,
# with doctl signed in (`doctl auth init`). Needs: doctl, psql (matching the server major), openssl, curl 7.75 or later,
# and age (its age-keygen makes the key the backups are encrypted to).
#
# Usage: ENVIRONMENT=staging ./infra/digitalocean.sh <step>
# Steps, in order: database | roles | files | backups | droplet | firewall | dns | alerts (once the app answers) | summary
set -euo pipefail

ENVIRONMENT="${ENVIRONMENT:-staging}"      # staging | production
REGION="${REGION:-fra1}"                    # Frankfurt (spec 0001, "Hosting", "Data location and compliance")
PG_VERSION="${PG_VERSION:-18}"              # check: doctl databases options versions --engine pg
DB_CLUSTER="${DB_CLUSTER:-vetora-${ENVIRONMENT}-db}"   # another name for a new cluster beside a lost one (infra/runbook.md)
DB_SIZE="${DB_SIZE:-db-s-1vcpu-1gb}"
FILES_BUCKET="vetora-${ENVIRONMENT}-files"
BACKUP_REGION="${BACKUP_REGION:-ams3}"      # Amsterdam: another region than the database's (ADR 0023)
BACKUP_BUCKET="vetora-${ENVIRONMENT}-backups"
DROPLET="vetora-${ENVIRONMENT}"
DROPLET_SIZE="${DROPLET_SIZE:-s-1vcpu-2gb}"
DROPLET_IMAGE="ubuntu-24-04-x64"
DOMAIN="${DOMAIN:?set DOMAIN, e.g. vetora.example (registered at online.az, DNS hosted at DigitalOcean)}"
HOSTNAME_PREFIX=$([ "$ENVIRONMENT" = production ] && echo app || echo staging)
SSH_KEY_NAME="${SSH_KEY_NAME:?set SSH_KEY_NAME to the name of your public key in DigitalOcean (doctl compute ssh-key list)}"
STATE_DIR="infra/.state"                    # ids and generated passwords land here; git ignores it
mkdir -p "$STATE_DIR"

step="${1:-summary}"

cluster_id() { doctl databases list --format ID,Name --no-header | awk -v n="$DB_CLUSTER" '$2 == n {print $1}'; }
droplet_id() { doctl compute droplet list --format ID,Name --no-header | awk -v n="$DROPLET" '$2 == n {print $1}'; }
droplet_ip() { doctl compute droplet get "$(droplet_id)" --format PublicIPv4 --no-header; }

# Ask Spaces with a key to everything, "<access key> <secret>", for what doctl cannot do. The secret goes in through stdin,
# so no process list shows it.
spaces() {
  local maker="$1" secret="$2" region="$3"
  shift 3
  printf 'user = "%s:%s"\n' "$maker" "$secret" |
    curl --config - --fail-with-body --silent --show-error --aws-sigv4 "aws:amz:$region:s3" "$@"
}

# A private bucket and a key to it alone, whose two words go to a file of the state folder. doctl makes keys but no
# buckets, so a key to everything makes the bucket through the S3 API and is deleted again; `rules` is the bucket's
# lifecycle, when it has one.
private_bucket() {
  local bucket="$1" region="$2" holder="$3" key="$4" rules="${5:-}" secret
  if [ -s "$key" ]; then
    echo "$key is there, so nothing was made; to make the bucket $bucket again, move that file away first."
    return 0
  fi
  umask 077
  read -r maker secret < <(doctl spaces keys create "vetora-$ENVIRONMENT-setup" --grants 'bucket=;permission=fullaccess' --format AccessKey,SecretKey --no-header)
  trap 'doctl spaces keys delete "$maker" --force' EXIT
  local at="https://$region.digitaloceanspaces.com/$bucket"
  spaces "$maker" "$secret" "$region" --header 'x-amz-acl: private' --request PUT "$at"
  if [ -n "$rules" ]; then
    spaces "$maker" "$secret" "$region" --request PUT "$at?lifecycle" --header 'content-type: application/xml' \
      --header "content-md5: $(printf %s "$rules" | openssl dgst -md5 -binary | openssl base64)" --data-binary "$rules"
    echo "The rules as the bucket has them:"
    spaces "$maker" "$secret" "$region" "$at?lifecycle"
    echo
  fi
  doctl spaces keys create "vetora-$ENVIRONMENT-$holder" --grants "bucket=$bucket;permission=readwrite" --format AccessKey,SecretKey --no-header > "$key"
}

# One rule: what is under a prefix is deleted after so many days.
expires() { printf '<Rule><ID>%s</ID><Filter><Prefix>%s/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>%s</Days></Expiration></Rule>' "$1" "$1" "$2"; }

case "$step" in
  database)
    # Managed Postgres with its pooler. A Standard cluster has no standby node after 2026-11-30;
    # add one (Advanced cluster) before real client data arrives (spec 0001, "Backups and recovery").
    if [ -z "$(cluster_id)" ]; then
      doctl databases create "$DB_CLUSTER" --engine pg --version "$PG_VERSION" --region "$REGION" --size "$DB_SIZE" --num-nodes 1 --wait
    fi
    id="$(cluster_id)"; echo "$id" > "$STATE_DIR/$ENVIRONMENT.db-cluster-id"
    doctl databases get "$id" --format Name,Status,Region,Version
    ;;

  roles)
    # The vetora database (UTF8, ICU root collation) and the three base roles, as doadmin.
    # Mirrors infra/postgres/init/01-vetora.sql (local); keep the two in step.
    id="$(cat "$STATE_DIR/$ENVIRONMENT.db-cluster-id")"
    admin_uri="$(doctl databases connection "$id" --format URI --no-header)"
    for role in migrator app backup; do
      f="$STATE_DIR/$ENVIRONMENT.vetora_${role}.password"
      [ -f "$f" ] || openssl rand -base64 30 | tr -d '/+=' > "$f"
    done
    psql "$admin_uri" -v ON_ERROR_STOP=1 \
      -v migrator_password="$(cat "$STATE_DIR/$ENVIRONMENT.vetora_migrator.password")" \
      -v app_password="$(cat "$STATE_DIR/$ENVIRONMENT.vetora_app.password")" \
      -v backup_password="$(cat "$STATE_DIR/$ENVIRONMENT.vetora_backup.password")" <<'SQL'
CREATE ROLE vetora_migrator LOGIN PASSWORD :'migrator_password' CREATEROLE;
CREATE ROLE vetora_app LOGIN PASSWORD :'app_password';
CREATE ROLE vetora_backup LOGIN PASSWORD :'backup_password';
CREATE DATABASE vetora ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'und' TEMPLATE template0;
ALTER DATABASE vetora SET timezone TO 'UTC';
REVOKE CONNECT, TEMP ON DATABASE vetora FROM PUBLIC;
GRANT CONNECT ON DATABASE vetora TO vetora_migrator, vetora_app, vetora_backup;
GRANT CREATE, TEMP ON DATABASE vetora TO vetora_migrator;
\connect vetora
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vetora_migrator, vetora_app, vetora_backup;
SQL
    # The pooler in transaction mode carries request traffic for the app role (spec 0001, "Connections").
    doctl databases pool create "$id" vetora-app --db vetora --mode transaction --size 10 --user vetora_app
    echo "DATABASE_URL_POOLED: $(doctl databases pool get "$id" vetora-app --format URI --no-header)"
    echo "DATABASE_URL_DIRECT / MIGRATOR / BACKUP: take the cluster's direct host and port from"
    echo "  doctl databases connection $id  and use the vetora_<role> credentials from $STATE_DIR"
    ;;

  files)
    # The private Spaces bucket of patients' files (#87), and the API's key to it alone. Run it once.
    key="$STATE_DIR/$ENVIRONMENT.files-key"
    private_bucket "$FILES_BUCKET" "$REGION" api "$key"
    echo "Bucket $FILES_BUCKET. S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are the two words in $key: put them in the environment's secrets."
    ;;

  backups)
    # The bucket of the nightly backups in a second region, which forgets the daily ones after 30 days and the monthly
    # ones after a year; the backup role's key to it alone; and the key pair the backups are encrypted to (ADR 0023).
    key="$STATE_DIR/$ENVIRONMENT.backups-key"
    rules="<LifecycleConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">$(expires daily 30)$(expires monthly 366)</LifecycleConfiguration>"
    private_bucket "$BACKUP_BUCKET" "$BACKUP_REGION" backup "$key" "$rules"
    pair="$STATE_DIR/$ENVIRONMENT.backup-private-key"
    recipient="$STATE_DIR/$ENVIRONMENT.backup-public-key"
    if [ ! -s "$recipient" ]; then
      (umask 077; age-keygen -o "$pair")
      age-keygen -y "$pair" > "$recipient"
    fi
    echo "Bucket $BACKUP_BUCKET. BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY are the two words in $key: put them in the environment's secrets,"
    echo "with DATABASE_URL_BACKUP, vetora_backup's direct URL. BACKUP_RECIPIENT, for apps/api/config/deploy.$ENVIRONMENT.yml: $(cat "$recipient")"
    if [ -f "$pair" ]; then
      echo "THE PRIVATE KEY IS IN $pair. Put it in your password manager and on paper in a second place, then delete the file:"
      echo "without it no backup can be read, and whoever has it can read them all."
    fi
    ;;

  droplet)
    # One droplet per environment runs kamal-proxy, the api with its renderer (ADR 0018), the backups (ADR 0023), and the web service.
    # cloud-init creates the key only `deploy` user Kamal connects as and turns on automatic security updates.
    key_id="$(doctl compute ssh-key list --format ID,Name --no-header | awk -v n="$SSH_KEY_NAME" '$2 == n {print $1}')"
    pubkey="$(doctl compute ssh-key get "$key_id" --format PublicKey --no-header)"
    if [ -z "$(droplet_id)" ]; then
      doctl compute droplet create "$DROPLET" --region "$REGION" --size "$DROPLET_SIZE" --image "$DROPLET_IMAGE" \
        --ssh-keys "$key_id" --enable-monitoring --tag-names "vetora,$ENVIRONMENT" --wait \
        --user-data "$(cat <<CLOUDINIT
#cloud-config
users:
  - name: deploy
    groups: [sudo, docker]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - $pubkey
package_update: true
packages: [unattended-upgrades]
runcmd:
  - [sed, -i, 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/', /etc/ssh/sshd_config]
  - [systemctl, restart, ssh]
  - [dpkg-reconfigure, -f, noninteractive, unattended-upgrades]
CLOUDINIT
)"
    fi
    echo "$(droplet_id)" > "$STATE_DIR/$ENVIRONMENT.droplet-id"
    echo "Droplet $DROPLET at $(droplet_ip). Next: kamal server bootstrap -c apps/api/config/deploy.yml -d $ENVIRONMENT (installs Docker)."
    ;;

  firewall)
    # The database accepts connections only from the droplet (and your laptop while you provision).
    doctl databases firewalls append "$(cat "$STATE_DIR/$ENVIRONMENT.db-cluster-id")" --rule "droplet:$(droplet_id)"
    [ -z "$(doctl compute firewall list --format Name --no-header | grep -x "vetora-$ENVIRONMENT")" ] || exit 0
    doctl compute firewall create --name "vetora-$ENVIRONMENT" --droplet-ids "$(droplet_id)" \
      --inbound-rules "protocol:tcp,ports:22,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:80,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:443,address:0.0.0.0/0,address:::/0" \
      --outbound-rules "protocol:tcp,ports:all,address:0.0.0.0/0,address:::/0 protocol:udp,ports:all,address:0.0.0.0/0,address:::/0 protocol:icmp,address:0.0.0.0/0,address:::/0"
    ;;

  dns)
    # One host per environment, app at / and API at /api on the same origin (spec 0001, "Domain and DNS").
    doctl compute domain create "$DOMAIN" 2>/dev/null || true
    doctl compute domain records create "$DOMAIN" --record-type A --record-name "$HOSTNAME_PREFIX" --record-data "$(droplet_ip)" --record-ttl 300
    echo "Host: $HOSTNAME_PREFIX.$DOMAIN -> $(droplet_ip). Put it in apps/*/config/deploy.$ENVIRONMENT.yml"
    ;;

  alerts)
    # What tells you that the server is down, which can report nothing itself (#118): an uptime check of /api/health,
    # which asks the database too, and the droplet's memory and disk. ALERT_EMAIL has to be one of your DigitalOcean account's.
    email="${ALERT_EMAIL:?set ALERT_EMAIL to an address of your DigitalOcean account}"
    host="$HOSTNAME_PREFIX.$DOMAIN"
    check_id() { doctl monitoring uptime list --format ID,Name --no-header | awk -v n="vetora-$ENVIRONMENT" '$2 == n {print $1}'; }
    if [ -n "$(check_id)" ]; then
      echo "The check vetora-$ENVIRONMENT is there already; its alerts: doctl monitoring uptime alert list $(check_id)"
      exit 0
    fi
    doctl monitoring uptime create "vetora-$ENVIRONMENT" --target "https://$host/api/health" --type https --regions eu_west,us_east
    doctl monitoring uptime alert create "$(check_id)" --name "vetora $ENVIRONMENT is down" --type down --period 2m --emails "$email"
    doctl monitoring uptime alert create "$(check_id)" --name "vetora $ENVIRONMENT certificate expires" --type ssl_expiry --comparison less_than --threshold 14 --period 1h --emails "$email"
    for what in memory disk; do
      doctl monitoring alert create --type "v1/insights/droplet/${what}_utilization_percent" --compare GreaterThan --value 80 --window 10m \
        --entities "$(droplet_id)" --emails "$email" --description "vetora $ENVIRONMENT: $what over 80 percent"
    done
    echo "Now prove the other way too: kamal app exec -c apps/api/config/deploy.yml -d $ENVIRONMENT 'node apps/api/dist/report-test-error.js' (infra/runbook.md)."
    ;;

  summary)
    echo "Environment: $ENVIRONMENT ($REGION)"
    echo "Cluster:  $(cluster_id || true)"
    echo "Droplet:  $(droplet_id || true) $(droplet_ip 2>/dev/null || true)"
    echo "Files:    $FILES_BUCKET"
    echo "Backups:  $BACKUP_BUCKET ($BACKUP_REGION)"
    echo "What to set up besides, and what to do when an alert arrives: infra/runbook.md"
    ;;

  *)
    echo "unknown step: $step (database | roles | files | backups | droplet | firewall | dns | alerts | summary)" >&2; exit 2
    ;;
esac
