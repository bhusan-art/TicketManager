#!/usr/bin/env bash
# The office certificate authority (CA): HTTPS for an office-only server, with no browser warnings
# once each device trusts the CA. See docs/TLS.md.
#
#   ./deploy/office-ca.sh init expenses.scorigx.com [192.168.1.20 ...]
#       Makes the CA (once) and the server certificate. The CA may only vouch for the names and
#       addresses given here (and subdomains of the names), so even if its key leaked it could
#       not be used to fake Google, a bank or any other site.
#   ./deploy/office-ca.sh renew        New server certificate when the current one has under
#                                      30 days left. Safe to run daily (cron, see docs/TLS.md).
#   ./deploy/office-ca.sh renew --force   New server certificate now.
#   ./deploy/office-ca.sh status       What is installed, its expiry and the CA fingerprint.
#
# Files (deploy/ca and deploy/certs are not in git):
#   deploy/ca/root.key          CA root key. Move it to a USB stick after init (docs/TLS.md).
#   deploy/ca/root.crt          CA root certificate: what devices install.
#   deploy/ca/issuing.key/.crt  Issuing CA, signs the server certificate. Needed for renewals.
#   deploy/ca/names             The names and addresses the server certificate is for.
#   deploy/certs/fullchain.pem, privkey.pem   What nginx serves.
#   deploy/certs/ca.crt         Copy of root.crt, downloadable at http://<server>/ca.crt.
set -euo pipefail
umask 077

cd "$(dirname "$0")"
deploy_dir=$(pwd)
ca_dir="$deploy_dir/ca"
certs_dir="$deploy_dir/certs"

ROOT_DAYS=3650     # 10 years: the CA devices trust.
ISSUING_DAYS=1825  # 5 years: renewed automatically by `renew` near the end.
SERVER_DAYS=397    # 13 months: the most Apple devices accept.
RENEW_DAYS=30

die() { echo "office-ca: $*" >&2; exit 1; }
command -v openssl >/dev/null || die "openssl is not installed (sudo apt -y install openssl)"

is_ip() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ || "$1" == *:* ]]; }

# Name constraints for the CA: only these DNS names (and their subdomains) and these addresses.
# Any IP version with no address given is excluded entirely.
constraints() {
  local out=() n v4=0 v6=0
  for n in "$@"; do
    if [[ "$n" == *:* ]]; then
      out+=("permitted;IP:$n/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")
      v6=1
    elif is_ip "$n"; then
      out+=("permitted;IP:$n/255.255.255.255")
      v4=1
    else
      out+=("permitted;DNS:$n")
    fi
  done
  ((v4 == 1)) || out+=("excluded;IP:0.0.0.0/0.0.0.0")
  ((v6 == 1)) || out+=("excluded;IP:::/::")
  local IFS=,
  echo "${out[*]}"
}

san_list() {
  local out=() n
  for n in "$@"; do
    if is_ip "$n"; then out+=("IP:$n"); else out+=("DNS:$n"); fi
  done
  local IFS=,
  echo "${out[*]}"
}

fingerprint() { openssl x509 -in "$1" -noout -fingerprint -sha256 | cut -d= -f2; }
expiry() { openssl x509 -in "$1" -noout -enddate | cut -d= -f2; }

make_issuing() {
  local names
  read -r -a names <"$ca_dir/names"
  openssl ecparam -name prime256v1 -genkey -noout -out "$ca_dir/issuing.key"
  openssl req -new -key "$ca_dir/issuing.key" -subj "/O=TicketManager Office/CN=TicketManager Office Issuing CA" \
    -out "$ca_dir/issuing.csr"
  openssl x509 -req -in "$ca_dir/issuing.csr" -CA "$ca_dir/root.crt" -CAkey "$ca_dir/root.key" \
    -days "$ISSUING_DAYS" -sha384 -out "$ca_dir/issuing.crt" -extfile <(
      cat <<EOF
basicConstraints = critical, CA:true, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
extendedKeyUsage = serverAuth
nameConstraints = critical, $(constraints "${names[@]}")
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
EOF
    ) 2>/dev/null
  rm -f "$ca_dir/issuing.csr"
  echo "Made the issuing CA, valid until $(expiry "$ca_dir/issuing.crt")."
}

make_server() {
  local names
  read -r -a names <"$ca_dir/names"
  local tmp
  tmp=$(mktemp -d)
  openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/privkey.pem"
  openssl req -new -key "$tmp/privkey.pem" -subj "/CN=${names[0]}" -out "$tmp/server.csr"
  openssl x509 -req -in "$tmp/server.csr" -CA "$ca_dir/issuing.crt" -CAkey "$ca_dir/issuing.key" \
    -days "$SERVER_DAYS" -sha256 -out "$tmp/server.crt" -extfile <(
      cat <<EOF
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = $(san_list "${names[@]}")
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
EOF
    ) 2>/dev/null
  openssl verify -CAfile "$ca_dir/root.crt" -untrusted "$ca_dir/issuing.crt" "$tmp/server.crt" >/dev/null ||
    die "the new server certificate did not verify; nothing was changed"
  mkdir -p "$certs_dir"
  cat "$tmp/server.crt" "$ca_dir/issuing.crt" >"$tmp/fullchain.pem"
  install -m 644 "$tmp/fullchain.pem" "$certs_dir/fullchain.pem"
  install -m 600 "$tmp/privkey.pem" "$certs_dir/privkey.pem"
  install -m 644 "$ca_dir/root.crt" "$certs_dir/ca.crt"
  rm -rf "$tmp"
  echo "Made the server certificate for ${names[*]}, valid until $(expiry "$certs_dir/fullchain.pem")."
}

reload_nginx() {
  # The web container may not be running yet; it picks the files up when it starts.
  (cd "$deploy_dir/.." && docker compose exec -T web nginx -s reload) >/dev/null 2>&1 &&
    echo "Reloaded nginx." || true
}

cmd_init() {
  (($# >= 1)) || die "usage: $0 init <host name> [more names or IP addresses]"
  [[ ! -f "$ca_dir/root.crt" ]] ||
    die "the CA already exists in deploy/ca. Use 'renew --force' for a new server certificate.
To start over (every device must then install the new CA), delete deploy/ca first."
  local n
  for n in "$@"; do
    [[ "$n" =~ ^[A-Za-z0-9.:-]+$ ]] || die "'$n' is not a host name or IP address"
  done
  mkdir -p "$ca_dir"
  chmod 700 "$ca_dir"
  echo "$*" >"$ca_dir/names"

  openssl ecparam -name secp384r1 -genkey -noout -out "$ca_dir/root.key"
  openssl req -x509 -new -key "$ca_dir/root.key" -sha384 -days "$ROOT_DAYS" \
    -subj "/O=TicketManager Office/CN=TicketManager Office Root CA ($1)" \
    -addext "basicConstraints=critical,CA:true,pathlen:1" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "nameConstraints=critical,$(constraints "$@")" \
    -addext "subjectKeyIdentifier=hash" \
    -out "$ca_dir/root.crt"
  chmod 644 "$ca_dir/root.crt"
  echo "Made the CA root, valid until $(expiry "$ca_dir/root.crt")."
  make_issuing
  make_server
  reload_nginx
  cat <<EOF

Done. Next (docs/TLS.md):
  1. In .env: PUBLIC_URL=https://$1 then: docker compose up -d web
  2. Install the CA on every device: http://$1/ca.crt
     Check its fingerprint matches before trusting it:
     SHA-256 $(fingerprint "$ca_dir/root.crt")
  3. Copy deploy/ca/root.key to a USB stick kept in a safe, then delete it here
     (renewals don't need it for 5 years).
  4. Add the daily renewal to cron (docs/TLS.md, step 5).
EOF
}

cmd_renew() {
  [[ -f "$ca_dir/root.crt" && -f "$ca_dir/names" ]] || die "no CA yet: run '$0 init <host name>' first"
  local force=0
  [[ "${1:-}" == --force ]] && force=1
  local changed=0
  if [[ ! -f "$ca_dir/issuing.crt" ]] ||
    ! openssl x509 -in "$ca_dir/issuing.crt" -noout -checkend $(((SERVER_DAYS + RENEW_DAYS) * 86400)) >/dev/null; then
    [[ -f "$ca_dir/root.key" ]] ||
      die "the issuing CA ends $(expiry "$ca_dir/issuing.crt" 2>/dev/null || echo soon) and needs the root key.
Put root.key from the USB stick back in deploy/ca, run renew again, then remove it."
    make_issuing
    force=1
  fi
  if ((force == 1)) || [[ ! -f "$certs_dir/fullchain.pem" ]] ||
    ! openssl x509 -in "$certs_dir/fullchain.pem" -noout -checkend $((RENEW_DAYS * 86400)) >/dev/null; then
    make_server
    changed=1
  fi
  if ((changed == 1)); then
    reload_nginx
  else
    echo "The server certificate is good until $(expiry "$certs_dir/fullchain.pem"); nothing to do."
  fi
}

cmd_status() {
  [[ -f "$ca_dir/root.crt" ]] || { echo "No office CA in deploy/ca."; return 0; }
  echo "Names:            $(cat "$ca_dir/names")"
  echo "CA root:          valid until $(expiry "$ca_dir/root.crt")"
  echo "CA fingerprint:   SHA-256 $(fingerprint "$ca_dir/root.crt")"
  [[ -f "$ca_dir/root.key" ]] && echo "CA root key:      still on this server (move it to a USB stick)" ||
    echo "CA root key:      not on this server (good)"
  [[ -f "$ca_dir/issuing.crt" ]] && echo "Issuing CA:       valid until $(expiry "$ca_dir/issuing.crt")"
  [[ -f "$certs_dir/fullchain.pem" ]] && echo "Server cert:      valid until $(expiry "$certs_dir/fullchain.pem")"
  return 0
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  renew) shift; cmd_renew "$@" ;;
  status) cmd_status ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
