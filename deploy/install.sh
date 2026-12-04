#!/usr/bin/env bash
# One command that puts the whole TicketManager server on a fresh Ubuntu (or Debian) machine,
# and the same command again later to update it.
#
#   curl -fsSL https://raw.githubusercontent.com/bhusan-art/TicketManager/main/deploy/install.sh | sudo bash
#
# or, once it is installed:
#
#   sudo /opt/ticketmanager/deploy/install.sh
#
# It installs Docker and the tools it needs, downloads the app to /opt/ticketmanager, asks a few
# questions (address, HTTPS, your email, the mailbox), makes all passwords and secrets, sets up
# HTTPS and the firewall, starts everything, checks it with preflight.sh and prints where to
# sign in. Running it again takes a backup, downloads the newest version and restarts the app
# with the same settings. Step by step: docs/INSTALL.md
#
# Options:
#   --reconfigure     ask the questions again (secrets and data are kept)
#   --yes             no questions: answers come from the TM_* variables below or the defaults
#   --dir <folder>    where the app lives (default /opt/ticketmanager)
#   --branch <name>   which version to run (default main)
#   --no-firewall     leave the firewall alone
#
# Answers for --yes (all optional except as noted):
#   TM_ADDRESS        expenses.yourcompany.com or the VM's IP (default: the VM's IP)
#   TM_HTTPS          letsencrypt | office | own   (default: letsencrypt for a name, office for an IP)
#   TM_ADMIN_EMAIL, TM_ADMIN_NAME, TM_TZ, TM_MAIL and TM_SMTP_*: see deploy/setup.sh
#   TM_GOOGLE_CLIENT_ID, TM_GOOGLE_CLIENT_SECRET   Google sign-in (docs/GOOGLE_SIGNIN.md)
#
# Everything sits inside main(), so `curl ... | sudo bash` reads the whole script before it runs.

main() {
  set -euo pipefail
  umask 022

  local repo_url="${TM_REPO:-https://github.com/bhusan-art/TicketManager.git}"
  local dir="${TM_DIR:-/opt/ticketmanager}" branch="${TM_BRANCH:-main}"
  local reconfigure=false yes=false firewall=true

  while (($# > 0)); do
    case "$1" in
      --reconfigure) reconfigure=true ;;
      --yes | -y) yes=true ;;
      --dir) dir=${2:?--dir needs a folder}; shift ;;
      --branch) branch=${2:?--branch needs a name}; shift ;;
      --no-firewall) firewall=false ;;
      -h | --help) sed -n '2,31p' "${BASH_SOURCE[0]:-$0}" 2>/dev/null | sed 's/^# \{0,1\}//'; return 0 ;;
      *) die "unknown option $1 (try --help)" ;;
    esac
    shift
  done

  [[ $(id -u) == 0 ]] || die "run it with sudo:  sudo bash $0"
  # Piped from curl, the questions must come from the keyboard, not from the pipe.
  if ! $yes && [[ ! -t 0 ]]; then
    if { : </dev/tty; } 2>/dev/null; then
      exec </dev/tty
    else
      die "no keyboard to answer the questions; run it in a terminal or add --yes"
    fi
  fi

  banner "TicketManager server install"
  check_os

  # ------------------------------------------------------------------------------------------
  step "1/8" "Installing system packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  local packages=(git openssl curl ca-certificates ufw cron iproute2 dnsutils)
  case "$(systemd-detect-virt 2>/dev/null || true)" in
    kvm | qemu) packages+=(qemu-guest-agent) ;;
  esac
  apt-get install -y -qq "${packages[@]}" >/dev/null
  if [[ " ${packages[*]} " == *" qemu-guest-agent "* ]]; then
    systemctl enable --now qemu-guest-agent >/dev/null 2>&1 || true
  fi
  systemctl enable --now cron >/dev/null 2>&1 || true
  ok "git, openssl, curl, firewall and cron are installed"

  # ------------------------------------------------------------------------------------------
  step "2/8" "Installing Docker"
  install_docker
  ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null) with Compose $(docker compose version --short)"

  # ------------------------------------------------------------------------------------------
  step "3/8" "Getting the app"
  local first_install=true
  [[ -f "$dir/.env" ]] && first_install=false
  get_code "$dir" "$branch" "$repo_url" "$first_install"
  cd "$dir"
  mkdir -p backups deploy/certs deploy/acme

  # ------------------------------------------------------------------------------------------
  step "4/8" "Settings"
  local conf=deploy/install.conf address https_mode
  address=$(conf_value TM_ADDRESS)
  https_mode=$(conf_value TM_HTTPS)
  if $first_install || $reconfigure || [[ -z "$address" ]]; then
    ask_address_and_https
    run_setup
    ask_google
    {
      echo "# Answers from deploy/install.sh. Change them with: sudo deploy/install.sh --reconfigure"
      echo "TM_ADDRESS=$address"
      echo "TM_HTTPS=$https_mode"
    } >"$conf"
  else
    ok "keeping your settings ($address, HTTPS: $(https_label "$https_mode")). To change them: --reconfigure"
  fi
  chmod 600 .env
  local tz
  tz=$(env_value TZ)
  [[ -n "$tz" ]] && timedatectl set-timezone "$tz" >/dev/null 2>&1 || true

  # ------------------------------------------------------------------------------------------
  step "5/8" "Firewall"
  if $firewall; then
    setup_firewall
  else
    ok "left alone (--no-firewall)"
  fi

  # ------------------------------------------------------------------------------------------
  step "6/8" "HTTPS certificate"
  local https_ready=false
  local https_note=""
  prepare_certificate

  # ------------------------------------------------------------------------------------------
  step "7/8" "Building and starting the app (the first time takes 5 to 10 minutes)"
  docker compose up -d --build --remove-orphans
  wait_healthy
  if [[ "$https_mode" == letsencrypt && $https_ready == false ]]; then
    lets_encrypt
  fi
  if [[ "$https_ready" == true ]] && ! web_serves_https; then
    # nginx picks HTTP or HTTPS when it starts, so restart it once a certificate is in place.
    docker compose restart web >/dev/null
    wait_healthy
  fi

  # ------------------------------------------------------------------------------------------
  step "8/8" "Checking everything"
  ./deploy/preflight.sh || true

  summary
}

# ---- Small helpers --------------------------------------------------------------------------

die() {
  printf '\n\033[31minstall: %s\033[0m\n' "$*" >&2
  exit 1
}
banner() { printf '\n\033[1m%s\033[0m\n' "$*"; }
step() { printf '\n\033[1;36m[%s] %s\033[0m\n' "$1" "$2"; }
ok() { printf '  \033[32mOK\033[0m    %s\n' "$*"; }
note() { printf '  \033[33mNOTE\033[0m  %s\n' "$*"; }

env_value() { grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' || true; }
conf_value() {
  local v="${!1:-}"
  [[ -n "$v" ]] && { echo "$v"; return; }
  grep -E "^$1=" deploy/install.conf 2>/dev/null | tail -n 1 | cut -d= -f2- || true
}
is_ip() { [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; }
version_at_least() { [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n 1)" == "$2" ]]; }

# ask VAR "Question" "default"
ask() {
  local var=$1 question=$2 default=$3 answer
  if [[ -n "${!var:-}" ]]; then return; fi
  if $yes; then
    printf -v "$var" '%s' "$default"
    return
  fi
  read -r -p "  $question${default:+ [$default]}: " answer
  printf -v "$var" '%s' "${answer:-$default}"
}

https_label() {
  case "$1" in
    letsencrypt) echo "Let's Encrypt" ;;
    office) echo "office certificate" ;;
    own) echo "your own certificate" ;;
    *) echo "$1" ;;
  esac
}

main_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}' |
    head -n 1
}

check_os() {
  local id="" version=""
  if [[ -f /etc/os-release ]]; then
    id=$(. /etc/os-release && echo "${ID:-}")
    version=$(. /etc/os-release && echo "${VERSION_ID:-}")
  fi
  case "$id" in
    ubuntu | debian) ok "$id $version" ;;
    *) die "this script is for Ubuntu or Debian (found: ${id:-unknown}). See docs/DEPLOY.md for other systems" ;;
  esac
  command -v apt-get >/dev/null || die "apt-get is missing"
  command -v systemctl >/dev/null || note "no systemd here: services won't start on boot by themselves"
}

# ---- Docker ---------------------------------------------------------------------------------

install_docker() {
  local compose=""
  if command -v docker >/dev/null; then
    compose=$(docker compose version --short 2>/dev/null | sed 's/^v//' || true)
  fi
  if [[ -z "$compose" ]] || ! version_at_least "$compose" 2.20; then
    echo "  Installing Docker from docker.com (Ubuntu's own docker.io is too old)..."
    curl -fsSL https://get.docker.com | sh >/dev/null
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  local i
  for i in $(seq 1 30); do
    docker info >/dev/null 2>&1 && break
    sleep 1
  done
  docker info >/dev/null 2>&1 || die "Docker is installed but not running (systemctl status docker)"
  # Lets the person who ran sudo use docker without sudo after signing in again.
  if [[ -n "${SUDO_USER:-}" && "$SUDO_USER" != root ]] && ! id -nG "$SUDO_USER" | grep -qw docker; then
    usermod -aG docker "$SUDO_USER"
    note "$SUDO_USER can use docker without sudo after signing out and back in"
  fi
}

# ---- Code -----------------------------------------------------------------------------------

get_code() {
  local dir=$1 branch=$2 url=$3 first=$4
  if [[ -d "$dir/.git" ]]; then
    cd "$dir"
    git config --global --add safe.directory "$dir" 2>/dev/null || true
    if ! $first && [[ -n "$(docker compose ps -q --status running backup 2>/dev/null)" ]]; then
      echo "  Taking a backup before updating..."
      docker compose exec -T backup sh /scripts/backup.sh once >/dev/null 2>&1 &&
        ok "backup saved in backups/" || note "the backup didn't finish; carrying on (docker compose logs backup)"
    fi
    if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
      die "files in $dir were changed by hand (git status shows which). Undo them, or move them aside, then run this again"
    fi
    local before
    before=$(git rev-parse --short HEAD)
    git fetch -q origin "$branch"
    git checkout -q "$branch" 2>/dev/null || git checkout -q -b "$branch" "origin/$branch"
    git merge -q --ff-only "origin/$branch" ||
      die "couldn't update to the newest $branch (git status in $dir shows why)"
    local after
    after=$(git rev-parse --short HEAD)
    [[ "$before" == "$after" ]] && ok "already the newest version ($after)" ||
      ok "updated $before -> $after"
  else
    if [[ -e "$dir" && -n "$(ls -A "$dir" 2>/dev/null)" ]]; then
      die "$dir exists and isn't TicketManager. Pick another folder with --dir, or empty it"
    fi
    mkdir -p "$(dirname "$dir")"
    git clone -q --branch "$branch" "$url" "$dir"
    ok "downloaded to $dir ($(git -C "$dir" rev-parse --short HEAD))"
  fi
  # A checkout made on Windows would break the shell scripts.
  find "$dir/deploy" -maxdepth 1 -name '*.sh' -exec sed -i 's/\r$//' {} + -exec chmod +x {} +
}

# ---- Questions ------------------------------------------------------------------------------

ask_address_and_https() {
  local ip suggested
  ip=$(main_ip)
  suggested=$(env_value PUBLIC_URL)
  suggested=${suggested#*://}
  suggested=${suggested%%[:/]*}
  [[ -z "$suggested" || "$suggested" == localhost ]] && suggested=$ip

  if ! $yes; then
    echo
    echo "  How will people open the app? Type a name such as expenses.yourcompany.com"
    echo "  (its DNS must point at this machine), or press Enter to use this machine's address."
  fi
  TM_ADDRESS="${TM_ADDRESS:-}"
  ask TM_ADDRESS "Address" "$suggested"
  address=${TM_ADDRESS#*://}
  address=${address%%[:/]*}
  address=$(tr '[:upper:]' '[:lower:]' <<<"$address")
  [[ -n "$address" ]] || die "an address is needed"

  local default_mode=letsencrypt
  is_ip "$address" && default_mode=office
  [[ -n "$https_mode" ]] && default_mode=$https_mode
  if ! $yes; then
    echo
    echo "  How should HTTPS work?"
    if ! is_ip "$address"; then
      echo "    letsencrypt  free trusted certificate. The server must be reachable from the internet on"
      echo "                 port 80 (port forward on your router). Renews itself."
    fi
    echo "    office       for an office-only server: this script makes its own certificate. Each"
    echo "                 phone and PC installs it once (the address is printed at the end)."
    echo "    own          you copy a certificate from your IT into deploy/certs yourself"
  fi
  TM_HTTPS="${TM_HTTPS:-}"
  ask TM_HTTPS "HTTPS" "$default_mode"
  https_mode=$TM_HTTPS
  case "$https_mode" in
    letsencrypt) ! is_ip "$address" || die "Let's Encrypt needs a name, not an IP address. Choose office" ;;
    office | own) ;;
    *) die "HTTPS must be letsencrypt, office or own" ;;
  esac
  ok "address $address, HTTPS: $(https_label "$https_mode")"
  echo
}

run_setup() {
  local args=()
  $yes && args+=(--yes)
  TM_DOMAIN=$address ./deploy/setup.sh "${args[@]}" --quiet
}

ask_google() {
  local id secret
  id=$(env_value GOOGLE_CLIENT_ID)
  if is_ip "$address" || [[ "$https_mode" != letsencrypt ]]; then
    # Google only accepts sign-in back to a public name with a trusted certificate.
    return 0
  fi
  if [[ -z "${TM_GOOGLE_CLIENT_ID:-}" ]] && ! $yes && [[ -z "$id" ]]; then
    echo
    echo "  Google sign-in is optional. If you've made a Google OAuth client (docs/GOOGLE_SIGNIN.md),"
    echo "  paste its Client ID now; otherwise press Enter and add it later with --reconfigure."
  fi
  TM_GOOGLE_CLIENT_ID="${TM_GOOGLE_CLIENT_ID:-}"
  ask TM_GOOGLE_CLIENT_ID "Google Client ID" "$id"
  [[ -n "$TM_GOOGLE_CLIENT_ID" ]] || return 0
  secret=$(env_value GOOGLE_CLIENT_SECRET)
  if [[ -z "${TM_GOOGLE_CLIENT_SECRET:-}" ]] && ! $yes; then
    read -r -s -p "  Google Client secret (not shown)${secret:+ [keep current]}: " TM_GOOGLE_CLIENT_SECRET
    echo
  fi
  set_env GOOGLE_CLIENT_ID "$TM_GOOGLE_CLIENT_ID"
  set_env GOOGLE_CLIENT_SECRET "${TM_GOOGLE_CLIENT_SECRET:-$secret}"
  ok "Google sign-in is set up"
}

set_env() {
  local key=$1 value=$2 tmp
  [[ "$value" != *'$'* && "$value" != *'"'* && "$value" != *"'"* ]] || die "$key can't contain \$ or quotes"
  tmp=$(mktemp .env.XXXXXX)
  chmod 600 "$tmp"
  if grep -qE "^$key=" .env; then
    awk -v k="$key" -v v="$value" 'index($0, k "=") == 1 { print k "=" v; next } { print }' .env >"$tmp"
  else
    cat .env >"$tmp"
    printf '%s=%s\n' "$key" "$value" >>"$tmp"
  fi
  mv "$tmp" .env
}

# ---- Firewall -------------------------------------------------------------------------------

setup_firewall() {
  command -v ufw >/dev/null || { note "ufw isn't available; firewall not changed"; return 0; }
  # SSH first, so enabling the firewall never locks you out.
  ufw allow OpenSSH >/dev/null 2>&1 || ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  if ufw --force enable >/dev/null 2>&1; then
    ok "only SSH, 80 and 443 are open (the database and Redis listen on this machine only)"
  else
    note "couldn't turn the firewall on here (normal inside a container)"
  fi
}

# ---- Certificates ---------------------------------------------------------------------------

has_cert() { [[ -s deploy/certs/fullchain.pem && -s deploy/certs/privkey.pem ]]; }

cert_matches_address() {
  has_cert || return 1
  if is_ip "$address"; then
    openssl x509 -in deploy/certs/fullchain.pem -noout -checkip "$address" 2>/dev/null | grep -q 'does match'
  else
    openssl x509 -in deploy/certs/fullchain.pem -noout -checkhost "$address" 2>/dev/null | grep -q 'does match'
  fi
}

cert_issuer_is_lets_encrypt() {
  openssl x509 -in deploy/certs/fullchain.pem -noout -issuer 2>/dev/null | grep -q "Let's Encrypt"
}

prepare_certificate() {
  case "$https_mode" in
    own)
      if has_cert; then
        cert_matches_address || note "the certificate in deploy/certs isn't for $address"
        https_ready=true
        ok "using the certificate in deploy/certs"
      else
        die "no certificate yet. Copy the certificate (with its intermediates) to
  $dir/deploy/certs/fullchain.pem and its key to $dir/deploy/certs/privkey.pem,
  then run this again: sudo $dir/deploy/install.sh"
      fi
      ;;
    office)
      office_certificate
      ;;
    letsencrypt)
      if has_cert && cert_matches_address && cert_issuer_is_lets_encrypt; then
        https_ready=true
        ok "Let's Encrypt certificate already in place (certbot renews it)"
      else
        ok "the app starts on plain HTTP first, so Let's Encrypt can check the name"
      fi
      ;;
  esac
}

office_certificate() {
  if [[ -x deploy/office-ca.sh ]]; then
    local names=("$address") ip
    ip=$(main_ip)
    [[ -n "$ip" && "$ip" != "$address" ]] && names+=("$ip")
    if [[ -f deploy/ca/root.crt ]]; then
      if [[ "$(cat deploy/ca/names 2>/dev/null)" != "${names[*]}" ]]; then
        note "the office certificate is for $(cat deploy/ca/names), not ${names[*]}."
        note "To start over: delete $dir/deploy/ca and run this again (every device then installs the new one)"
      fi
      ./deploy/office-ca.sh renew >/dev/null
      ok "office certificate is up to date"
    else
      ./deploy/office-ca.sh init "${names[@]}" >/dev/null
      ok "made the office certificate authority and a certificate for ${names[*]}"
    fi
    echo "17 4 * * * root $dir/deploy/office-ca.sh renew >/dev/null 2>&1" >/etc/cron.d/ticketmanager-office-ca
    https_ready=true
    https_note=office-ca
  else
    # Older versions without the office certificate authority: a self-signed certificate.
    if ! cert_matches_address; then
      ./deploy/self-signed-cert.sh "$address" >/dev/null 2>&1
      ok "made a self-signed certificate for $address"
    else
      ok "certificate for $address already in place"
    fi
    https_ready=true
    https_note=self-signed
  fi
}

lets_encrypt() {
  echo "  Asking Let's Encrypt for a certificate for $address..."
  apt-get install -y -qq certbot >/dev/null
  local email
  email=$(env_value BOOTSTRAP_ADMIN_EMAIL)
  if certbot certonly --webroot -w "$dir/deploy/acme" -d "$address" \
    --non-interactive --agree-tos -m "$email" --keep-until-expiring \
    --deploy-hook "$dir/deploy/install-cert.sh" >/tmp/ticketmanager-certbot.log 2>&1; then
    # The hook only runs when a certificate is new; copy it in either way.
    RENEWED_LINEAGE="/etc/letsencrypt/live/$address" "$dir/deploy/install-cert.sh" >/dev/null 2>&1 || true
    https_ready=true
    ok "got a Let's Encrypt certificate (it renews itself)"
  else
    note "Let's Encrypt couldn't reach http://$address from the internet (details: /tmp/ticketmanager-certbot.log)."
    note "Check the DNS record and that your router forwards port 80 to this machine."
    note "Using an office certificate for now; run this again once that is fixed."
    https_mode=office
    office_certificate
    https_mode=letsencrypt
    https_note="${https_note}+lets-encrypt-failed"
  fi
}

web_serves_https() {
  docker compose logs web 2>/dev/null | grep 'pick-config' | tail -n 1 | grep -q 'HTTPS on'
}

wait_healthy() {
  local service id health all
  printf '  Waiting for the app to start'
  for _ in $(seq 1 120); do
    all=true
    for service in postgres redis api worker web; do
      id=$(docker compose ps -q "$service" 2>/dev/null)
      health=""
      [[ -z "$id" ]] || health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)
      [[ "$health" == healthy || ("$service" == web && "$health" == running) ]] || all=false
    done
    if $all; then
      echo
      ok "all services are up"
      return 0
    fi
    printf '.'
    sleep 5
  done
  echo
  docker compose ps
  die "the app didn't start within 10 minutes. See: cd $dir && docker compose logs --tail=50 api web"
}

# ---- The end --------------------------------------------------------------------------------

summary() {
  local url admin password scheme=https
  [[ "$https_ready" == true ]] || scheme=http
  url="$scheme://$address"
  admin=$(env_value BOOTSTRAP_ADMIN_EMAIL)
  password=$(env_value BOOTSTRAP_ADMIN_PASSWORD)

  banner "TicketManager is running"
  echo
  echo "  Open:            $url"
  echo "  Sign in as:      $admin"
  if [[ -n "$password" ]]; then
    echo "  First password:  $password"
    echo "                   (change it under Profile, then remove BOOTSTRAP_ADMIN_PASSWORD from $dir/.env)"
  fi
  case "$https_note" in
    office-ca*)
      echo
      echo "  Office certificate: on each phone and PC, open http://$address/ca.crt and install it"
      echo "  (docs/TLS.md shows how). Its fingerprint, to compare before trusting it:"
      echo "    SHA-256 $(openssl x509 -in deploy/ca/root.crt -noout -fingerprint -sha256 | cut -d= -f2)"
      [[ -f deploy/ca/root.key ]] &&
        echo "  Then copy $dir/deploy/ca/root.key to a USB stick kept safe and delete it here."
      ;;
    self-signed*)
      echo
      echo "  The certificate is self-signed: browsers warn once. Choose \"Advanced\" and continue."
      ;;
  esac
  [[ "$https_note" == *lets-encrypt-failed ]] &&
    echo "  Let's Encrypt didn't work yet (see above); this uses the office certificate meanwhile."
  if [[ "$(env_value SMTP_HOST)" == mailpit ]]; then
    echo
    echo "  No mailbox yet: add users with a temporary password (Admin > Users > Add user)."
    echo "  To send real email later: sudo $dir/deploy/install.sh --reconfigure (docs/EMAIL.md)"
  fi
  cat <<EOF

  Your settings and secrets are in $dir/.env. Keep a copy in a password manager.
  Backups run every night into $dir/backups.

  Update to the newest version:   sudo $dir/deploy/install.sh
  Change the answers:             sudo $dir/deploy/install.sh --reconfigure
  Check health:                   cd $dir && ./deploy/preflight.sh
EOF
}

main "$@"
