# Amnezia Agent

Small HTTP agent for an AmneziaWG node. It is deployed on each VPN server and
wraps `manage_amneziawg.sh` from `bivlked/amneziawg-installer`.

## HTTP Contract

All `/v1/*` endpoints require:

```http
Authorization: Bearer <AMNEZIA_AGENT_TOKEN>
```

Endpoints used by the main API:

```http
POST /v1/accesses
GET /v1/accesses/:accessId
DELETE /v1/accesses/:accessId
```

`POST /v1/accesses` accepts the payload sent by the main API:

```json
{
  "accessId": "amnezia:subscription-id",
  "username": "vpn_subscription-id",
  "subscriptionId": "subscription-id",
  "expiresAt": "2026-06-20T12:00:00.000Z",
  "status": "active"
}
```

The agent deterministically maps `accessId` to a safe AmneziaWG client name:

```text
svp_<sha256(accessId)[0..32]>
```

This keeps client names shell-safe and makes `GET`/`DELETE` stateless.

## VDS Setup

1. Install AmneziaWG with the installer script.
2. Make sure this file exists:

```bash
/root/awg/manage_amneziawg.sh
```

3. Clone this repository to the VDS and run the installer from the repo root:

```bash
cd /opt
git clone https://github.com/MinaBruh/amnezia-agent.git
cd /opt/amnezia-agent
sudo bash scripts/install-on-vds.sh
```

By default the agent listens on `127.0.0.1:3105`. For a quick remote test from
the main backend server, bind it to all interfaces and optionally restrict the
port with UFW:

```bash
sudo bash scripts/install-on-vds.sh \
  --host 0.0.0.0 \
  --backend-ip YOUR_BACKEND_PUBLIC_IP
```

The script prints the `agentUrl` and `agentToken` for the admin panel.

### Manual Setup

Create env:

```bash
cp .env.example /etc/amnezia-agent.env
nano /etc/amnezia-agent.env
```

Use a long random token:

```bash
openssl rand -hex 32
```

Run locally on the node:

```bash
set -a
. /etc/amnezia-agent.env
set +a
pnpm install
pnpm start
```

For production, keep the agent bound to `127.0.0.1` and expose it through
Nginx/Caddy with HTTPS, or bind it to `0.0.0.0` only behind a firewall that
allows requests from the main backend IP.

## Env

```env
AMNEZIA_AGENT_TOKEN=change-me-long-random-token
AMNEZIA_AGENT_HOST=127.0.0.1
AMNEZIA_AGENT_PORT=3105
AMNEZIA_AGENT_LOG_LEVEL=info
AMNEZIA_AGENT_SCRIPT_PATH=/root/awg/manage_amneziawg.sh
AMNEZIA_AGENT_DATA_DIR=/root/awg
AMNEZIA_AGENT_COMMAND_TIMEOUT_MS=30000
AMNEZIA_AGENT_CLIENT_NAME_PREFIX=svp
AMNEZIA_AGENT_USE_SUDO=false
AMNEZIA_AGENT_ADD_PSK=false
```

`AMNEZIA_AGENT_ADD_PSK=true` adds `--psk` to `manage_amneziawg.sh add`.

## Smoke Test

```bash
curl -s http://127.0.0.1:3105/health

curl -s \
  -H "Authorization: Bearer $AMNEZIA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"accessId":"amnezia:test","username":"test"}' \
  http://127.0.0.1:3105/v1/accesses

curl -s \
  -H "Authorization: Bearer $AMNEZIA_AGENT_TOKEN" \
  http://127.0.0.1:3105/v1/accesses/amnezia%3Atest

curl -s -X DELETE \
  -H "Authorization: Bearer $AMNEZIA_AGENT_TOKEN" \
  http://127.0.0.1:3105/v1/accesses/amnezia%3Atest
```
