#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="amnezia-agent"
ENV_FILE="/etc/${SERVICE_NAME}.env"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
HOST="127.0.0.1"
PORT="3105"
SCRIPT_PATH="/root/awg/manage_amneziawg.sh"
DATA_DIR="/root/awg"
TOKEN=""
BACKEND_IP=""
USE_SUDO="false"
ADD_PSK="false"
RUN_PNPM_INSTALL="true"

usage() {
  cat <<EOF
Usage:
  sudo bash scripts/install-on-vds.sh [options]

Options:
  --repo-dir PATH       Agent repository path. Default: auto-detected.
  --host HOST           Agent bind host. Default: 127.0.0.1.
                        Use 0.0.0.0 only with firewall/reverse proxy.
  --port PORT           Agent port. Default: 3105.
  --token TOKEN         Agent bearer token. Default: generated with openssl.
  --backend-ip IP       If set and ufw exists, allow only this IP to TCP port.
  --script-path PATH    AmneziaWG manage script. Default: /root/awg/manage_amneziawg.sh.
  --data-dir PATH       AmneziaWG data dir. Default: /root/awg.
  --use-sudo            Run manage script through sudo -n.
  --add-psk             Pass --psk to manage_amneziawg.sh add.
  --no-pnpm-install     Do not run pnpm install.
  -h, --help            Show help.

Examples:
  sudo bash scripts/install-on-vds.sh
  sudo bash scripts/install-on-vds.sh --host 0.0.0.0 --backend-ip 203.0.113.10
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo-dir)
      REPO_DIR="$2"
      shift 2
      ;;
    --host)
      HOST="$2"
      shift 2
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    --token)
      TOKEN="$2"
      shift 2
      ;;
    --backend-ip)
      BACKEND_IP="$2"
      shift 2
      ;;
    --script-path)
      SCRIPT_PATH="$2"
      shift 2
      ;;
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --use-sudo)
      USE_SUDO="true"
      shift
      ;;
    --add-psk)
      ADD_PSK="true"
      shift
      ;;
    --no-pnpm-install)
      RUN_PNPM_INSTALL="false"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this script as root: sudo bash scripts/install-on-vds.sh" >&2
  exit 1
fi

if [[ ! -f "${REPO_DIR}/package.json" || ! -f "${REPO_DIR}/src/server.ts" ]]; then
  echo "Cannot find amnezia-agent files in repo dir: ${REPO_DIR}" >&2
  exit 1
fi

if [[ ! -f "${SCRIPT_PATH}" ]]; then
  echo "Cannot find AmneziaWG manage script: ${SCRIPT_PATH}" >&2
  echo "Install AmneziaWG first with bivlked/amneziawg-installer." >&2
  exit 1
fi

if [[ ! "${PORT}" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "--port must be a valid TCP port" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node.js 22+ first." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if (( NODE_MAJOR < 22 )); then
  echo "Node.js 22+ is required. Current version: $(node -v)" >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    corepack enable
    corepack prepare pnpm@10.33.2 --activate
  else
    echo "pnpm is not installed and corepack is unavailable. Install pnpm first." >&2
    exit 1
  fi
fi

PNPM_BIN="$(command -v pnpm)"

if [[ -z "${TOKEN}" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    TOKEN="$(openssl rand -hex 32)"
  else
    TOKEN="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  fi
fi

if (( ${#TOKEN} < 24 )); then
  echo "--token must be at least 24 characters long" >&2
  exit 1
fi

cd "${REPO_DIR}"

if [[ "${RUN_PNPM_INSTALL}" == "true" ]]; then
  if [[ -f pnpm-lock.yaml ]]; then
    "${PNPM_BIN}" install --frozen-lockfile
  else
    "${PNPM_BIN}" install
  fi
fi

install -d -m 0755 "$(dirname "${ENV_FILE}")"
cat >"${ENV_FILE}" <<EOF
AMNEZIA_AGENT_TOKEN=${TOKEN}
AMNEZIA_AGENT_HOST=${HOST}
AMNEZIA_AGENT_PORT=${PORT}
AMNEZIA_AGENT_LOG_LEVEL=info
AMNEZIA_AGENT_SCRIPT_PATH=${SCRIPT_PATH}
AMNEZIA_AGENT_DATA_DIR=${DATA_DIR}
AMNEZIA_AGENT_COMMAND_TIMEOUT_MS=30000
AMNEZIA_AGENT_CLIENT_NAME_PREFIX=svp
AMNEZIA_AGENT_USE_SUDO=${USE_SUDO}
AMNEZIA_AGENT_ADD_PSK=${ADD_PSK}
EOF
chmod 0600 "${ENV_FILE}"

cat >"${SERVICE_FILE}" <<EOF
[Unit]
Description=Amnezia Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=${REPO_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${PNPM_BIN} start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now "${SERVICE_NAME}"

if [[ -n "${BACKEND_IP}" ]] && command -v ufw >/dev/null 2>&1; then
  ufw allow from "${BACKEND_IP}" to any port "${PORT}" proto tcp
fi

echo
echo "Amnezia agent installed."
echo "Service: ${SERVICE_NAME}"
echo "Env file: ${ENV_FILE}"
echo "Agent URL for admin panel:"
if [[ "${HOST}" == "127.0.0.1" || "${HOST}" == "localhost" ]]; then
  echo "  http://127.0.0.1:${PORT}"
  echo "  The agent is local-only. Use a reverse proxy/tunnel or reinstall with --host 0.0.0.0."
else
  echo "  http://<YOUR_VDS_PUBLIC_IP>:${PORT}"
fi
echo "Agent token for admin panel:"
echo "  ${TOKEN}"
echo
systemctl --no-pager --lines=20 status "${SERVICE_NAME}" || true
