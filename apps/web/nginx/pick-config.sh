#!/bin/sh
# Runs before nginx starts (official image hook). Serves HTTPS when certificates are present,
# otherwise plain HTTP. Reloads every 6 hours so renewed certificates are picked up.
set -eu
mkdir -p /etc/nginx/templates
rm -f /etc/nginx/conf.d/default.conf /etc/nginx/templates/*.template
if [ -s /etc/nginx/certs/fullchain.pem ] && [ -s /etc/nginx/certs/privkey.pem ]; then
  case "${PUBLIC_URL:-}" in
    https://*) ;;
    *) echo "pick-config: certificates found but PUBLIC_URL is not https://; set it in .env" >&2; exit 1 ;;
  esac
  case "${TLS_MIN_VERSION:-1.3}" in
    1.3)
      protocols="TLSv1.3"
      ciphers="# TLS 1.2 is off, so no TLS 1.2 cipher list."
      ;;
    1.2)
      protocols="TLSv1.2 TLSv1.3"
      # Forward-secret AEAD ciphers only, for devices that can't do TLS 1.3 yet.
      ciphers="ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;"
      ;;
    *) echo "pick-config: TLS_MIN_VERSION must be 1.3 or 1.2 (now: ${TLS_MIN_VERSION})" >&2; exit 1 ;;
  esac
  sed -e "s/__TLS_PROTOCOLS__/$protocols/" -e "s/__TLS12_CIPHERS__/$ciphers/" \
    /etc/nginx/https.conf.template >/etc/nginx/templates/default.conf.template
  echo "pick-config: HTTPS on (TLS ${TLS_MIN_VERSION:-1.3} and newer), redirecting HTTP to ${PUBLIC_URL}"
  (while sleep 21600; do nginx -s reload 2>/dev/null || true; done) &
else
  cp /etc/nginx/http.conf.template /etc/nginx/templates/default.conf.template
  echo "pick-config: no certificates in /etc/nginx/certs, serving plain HTTP"
fi
