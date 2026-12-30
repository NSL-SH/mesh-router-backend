# mesh-router-backend

Express.js API for Mesh Router domain management and route resolution. Handles user domain registration, verification, and multi-route management for the mesh network.

## API Endpoints

### Domain Management

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/available/:domain` | Public | Check if domain name is available |
| GET | `/domain/:userid` | Public | Get user's domain info |
| POST | `/domain` | Service key | Register or update domain |
| DELETE | `/domain` | Service key | Delete user's domain |
| GET | `/verify/:userid/:sig` | Public | Verify domain ownership via Ed25519 signature |
| POST | `/owner/v1/claim` | Owner key (signed payload) | A new owner takes a free name under a **random** owner id, returned in the answer (one name per key; same key + same name again = 200 no-op) |
| POST | `/owner/v1/rotate` / `/owner/v1/release` | Owner key (signed payload) | New owner key (the id stays) / give the name up |
| GET | `/owner/v1/key/:pubkey` | Public | `{serverDomain, owners: [{userid, domainName?}]}`: the owner ids a public key holds. Ids are not derived from keys, so this is how a key finds its id (`nsl` CLI, installer) |
| GET | `/user/email/:userid/:sig` | Ed25519 Signature | The owner's email (box self-check `ensure-email-synced.sh`): the record's `email` (copied from the 2.x Firebase accounts; 404 without one). An operator's id (`<uid>@yundera.com`) and a key owner have none and answer 404; operator boxes run `EMAIL_SYNC=false`, key owners gave their email at install |

### Routes v2 API (Redis-backed)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/routes/:userid/:sig` | Ed25519 Signature | Register routes (with validation) |
| DELETE | `/routes/:userid/:sig` | Ed25519 Signature | Delete all routes for a user |
| GET | `/routes/:userid` | Public | Get routes for a user |
| GET | `/resolve/v2/:domain` | Public | Resolve domain to routes with TTL info |

### Usage (DAU) API

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/usage/:userid/:sig` | Ed25519 Signature | A box reports `{date, apps[]}`: the apps someone opened on it that UTC day (today or yesterday). Sent by mesh-router-agent from the box's Caddy access log; opt-out on the box (`MESH_USAGE_REPORT=off`). Read with `mesh-cli usage summary\|app\|top` |

### Guard (fleet ban list) API

The fleet half of the boxes' IP bans (`src/services/Guard.ts`; design: yundera-root
`doc/study/pcs-edge-protection-study.md` §4.3). Each box's `guard-sync` (mesh-router-guard) reports
what its own CrowdSec banned and imports the list into it.

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/guard/v1/reports/:userid/:sig` | Ed25519 Signature | `{alerts: [{ip, scenario, at}]}`, at most 500, 30 requests an hour. An address reported by boxes of `GUARD_QUORUM` (3) distinct owners within 24 h gets a fleet ban: 24 h, doubling on each new quorum, capped at 7 days, lapsing once reports stop. Only `crowdsecurity/*` scenarios count, and only from boxes with `GUARD_TRUST_DAYS` (30) of history. Gateways, tunnel providers, the control plane, active boxes' IPs and private ranges are never banned |
| GET | `/guard/v1/list/:userid/:sig` | Ed25519 Signature | `{key, sig, payload}`: the fleet bans plus the public lists (Spamhaus DROP, DShield, blocklist.de, fetched hourly), `payload` signed with Ed25519 (base64). The box pins `key` the first time |

Ops: `mesh-cli guard status|fleet|lift <addr>|refresh`.

#### Route Types

Routes have a `type` field that determines how they're used:

| Type | Used By | Example |
|------|---------|---------|
| `ip` | OpenResty Gateway | `{type: "ip", ip: "88.187.147.189", port: 443}` |
| `domain` | OpenResty Gateway (connects by its `ip`) | `{type: "domain", domain: "88-187-147-189.ip.nsl.sh", port: 443}` |

#### Route Validation at Registration

When routes are submitted via `POST /routes/:userid/:sig`, the backend validates each route before storing:

1. **Connectivity Test**: Attempts to connect to the route (5 second timeout)
2. **SSL Verification**: For HTTPS routes, verifies the certificate is valid
3. **Only Healthy Routes Stored**: Routes that fail validation are rejected

Response includes both accepted and rejected routes:
```json
{
  "message": "Routes registered successfully.",
  "accepted": [
    {"type": "domain", "domain": "88-187-147-189.ip.nsl.sh", "port": 443}
  ],
  "rejected": [
    {"type": "domain", "domain": "88-187-147-189.ip.nsl.sh", "port": 80, "reason": "Connection timeout"}
  ],
  "domain": "myname.nsl.sh"
}
```

### Heartbeat & Status

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/heartbeat/:userid/:sig` | Ed25519 Signature | Update online status |
| GET | `/status/:userid` | Public | Check if user is online |

### Domain Activity & Cleanup

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/domains/active` | SERVICE_API_KEY | List all active domains (with recent route activity): owner ids, box IPs, DNS. Operators: `mesh-cli domains [--json]` |
| POST | `/admin/cleanup` | SERVICE_API_KEY | Manually trigger inactive domain cleanup (operators: `mesh-cli cleanup [--apply]`) |

### Certificate Authority (Private PKI)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/ca-cert` | Public | Get CA public certificate (PEM format) |
| POST | `/cert/:userid/:sig` | Ed25519 Signature | Sign a CSR and get certificate (hop name + optional IP SAN) |
| POST | `/gateway-cert/:ip` | GATEWAY_CERT_TOKEN | Sign a gateway's CSR (PEM body, RSA): `<ip-dashed>.gw.<zone>` + IP SAN, for the handoff between gateways; `:ip` must be in `DNS_GATEWAY_IPS` |
| GET | `/gateway/fallback-labels` | GATEWAY_CERT_TOKEN or service key | Live and pending users (a zone just created for a new domain) a gateway holds a fallback `*.<user>.<zone>` for: `{labels:[{label, liveSince?, pending?}]}` (nameserver `phase-1.1-gateway-tls.md` §6.3) |

### Example Usage

```bash
# Check domain availability
curl http://localhost:8192/available/myname
# Response: {"available":true,"message":"Domain name is available."}

# Resolve domain to routes (v2 API)
curl http://localhost:8192/resolve/v2/myname
# Response: {"userId":"abc123","domainName":"myname","serverDomain":"nsl.sh","routes":[{"ip":"10.77.0.5","port":443,"priority":1}],"routesTtl":580,"lastSeenOnline":"2024-01-15T10:30:00Z"}

# Register routes with validation (requires Ed25519 signature of userid)
curl -X POST http://localhost:8192/routes/{userid}/{signature} \
  -H "Content-Type: application/json" \
  -d '{
    "routes": [
      {"type": "domain", "ip": "88.187.147.189", "domain": "88-187-147-189.ip.nsl.sh", "port": 443, "priority": 1, "scheme": "https"},
      {"type": "domain", "ip": "88.187.147.189", "domain": "88-187-147-189.ip.nsl.sh", "port": 80, "priority": 1, "scheme": "http"}
    ]
  }'
# Response: {"message":"Routes registered successfully.","accepted":[...],"rejected":[...],"domain":"myname.nsl.sh"}

# Verify domain ownership
curl http://localhost:8192/verify/{userid}/{signature}
# Response: {"serverDomain":"nsl.sh","domainName":"myname"}

# Get CA certificate (gateway → box hop, or client trust)
curl http://localhost:8192/ca-cert
# Response: -----BEGIN CERTIFICATE-----\n...(PEM format)

# Request the box certificate (hop name <label>.box.<zone>, plus an IP SAN when publicIp is given)
curl -X POST http://localhost:8192/cert/{userid}/{signature} \
  -H "Content-Type: application/json" \
  -d '{"csr": "-----BEGIN CERTIFICATE REQUEST-----\n...", "publicIp": "2001:bc8:3021::1"}'
# Response: {"certificate":"-----BEGIN CERTIFICATE-----\n...","expiresAt":"2026-01-30T12:00:00.000Z","caCertificate":"..."}
# Certificate SANs: CERT_EXTRA_SANS, <label>.box.<zone>, IP 2001:bc8:3021::1 (no IP-encoded name)
```

## Getting Started

### Installation

```bash
pnpm install
```

### Configuration

**Environment Variables**:
| Variable | Required | Description |
|----------|----------|-------------|
| `SERVER_DOMAIN` | Yes | The server domain suffix for all user domains (e.g., `nsl.sh`) |
| `MONGO_URL` / `MONGO_DB` | Yes / No | MongoDB, the store of `nsl-router` (`src/store/`): connection string (secret) and database (default `mesh-router`). The backend does not start without it |
| `REDIS_URL` | Yes | Redis connection URL (e.g., `redis://localhost:6379`) |
| `ROUTES_TTL_SECONDS` | No | TTL for route entries in seconds (default: 600) |
| `DOMAIN_CACHE_TTL_SECONDS` | No | How long `GET /resolve/v2` keeps a label's store lookup in Redis (`domain:<label>`), unknown labels included; the backend's own writes drop the entry at once, so the TTL only bounds edits made straight in MongoDB. `0` = off (default: 60) |
| `SERVICE_API_KEY` | No | API key for service-to-service authentication (`Bearer <key>;<uid>`), the only auth of `POST`/`DELETE /domain` |
| `CA_CERT_PATH` | No | Path to CA certificate for PKI (default: `config/ca-cert.pem`) |
| `CA_KEY_PATH` | No | Path to CA private key for PKI (default: `config/ca-key.pem`) |
| `CERT_VALIDITY_HOURS` | No | Certificate validity in hours (default: 72) |
| `GATEWAY_CERT_TOKEN` | No | Token the gateways present on `POST /gateway-cert/:ip` for their mesh certificate (handoff between gateways), on the acme-dns httpreq routes (their `*.<zone>` and live or pending users' fallback `*.<user>.<zone>`) and on `GET /gateway/fallback-labels`; unset = closed (503) |
| `ACME_GATEWAY_RATE_LIMIT` | No | Challenge updates per hour per gateway credential (default: 300) |
| `DNS_CAA_GATEWAY_ISSUERS` | No | Extra CAA values in user zones that carry a CAA RRset, `\|`-separated, so the gateways' fallback orders pass it, e.g. `sectigo.com\|letsencrypt.org; accounturi=<gateway account>` (ZeroSSL = `sectigo.com`). Default: none |
| `DNS_GATEWAY_FALLBACK_REQUIRED` | No | `1`: a gateway missing a live user's fallback certificate leaves the answers (never the last one). Default: coverage only reported in `/dns/health` |
| `DNS_GATEWAY_FALLBACK_GRACE_MINUTES` | No | Minutes a zone may be live before the gateways are expected to cover it (default: 30) |
| `GATEWAY_CERT_VALIDITY_DAYS` | No | Gateway certificate validity in days (default: 30) |
| `CERT_EXTRA_SANS` | No | Extra DNS SANs on every box certificate, comma-separated (e.g. `*.ip.inojob.com` for the ip.<zone> nameserver). Default: none |
| `INACTIVE_DOMAIN_DAYS` | No | Days of inactivity before domain cleanup (default: 30) |
| `UNUSED_NAME_DAYS` | No | Days a name is held while no box is tracked for it, before the cleanup releases it (default: 90) |
| `DOMAIN_LOG_PATH` | No | Path for domain event audit log (default: `logs/domain-events.log`) |
| `CLEANUP_CRON_SCHEDULE` | No | Cron schedule for cleanup job (default: `0 3 * * *` - 3 AM daily) |
| `GUARD_QUORUM` | No | Distinct owners whose boxes must report an address within 24 h for a fleet ban (default: 3, minimum 2) |
| `GUARD_TRUST_DAYS` | No | Days of history (first report or list fetch) before a box's reports count (default: 30) |
| `GUARD_PUBLIC_LISTS` | No | Public lists merged into the fleet list, comma-separated from `spamhaus-drop,dshield,blocklist-de`, or `none` (default: all) |
| `GUARD_SIGNING_KEY` | No | base64 Ed25519 secret key (64 bytes) the list is signed with. Default: generated once and kept in Redis (`guard:signing-key`); boxes pin the public key, so keep it |

**Upgrading from 2.x** (3.0.0): Firebase and Firestore are gone. MongoDB is the only store: remove `STORE`, `FIRESTORE_MIRROR` and `GOOGLE_APPLICATION_CREDENTIALS` (and the service-account mount), keep `MONGO_URL`. A leftover `STORE=firestore` stops the start. A 2.x backend still on `STORE=firestore` must first run 2.4.x with `MONGO_URL` (the mirror), check `mesh-cli store-diff`, switch to `STORE=mongo`, then upgrade. Firebase ID tokens are no longer accepted (`POST`/`DELETE /domain` take the service key), `/user/email` answers the record's `email` only, and the `reset-link`, `backfill-email`, `backfill-owner-uid`, `store-diff` and `cutover-check` commands are removed.

### Development

#### Option 1: Docker (Recommended)

See [backend-dev/README.md](./backend-dev/README.md) for the Docker-based development environment with hot reload.

```bash
cd backend-dev
./start.sh      # Linux/Mac
.\start.ps1     # Windows
```

#### Option 2: Local

```bash
pnpm start      # Development with hot reload
pnpm build      # Build TypeScript
pnpm exec       # Build and run
```

### Testing

```bash
# Using Docker dev environment
cd backend-dev
./test.sh       # Linux/Mac
.\test.ps1      # Windows

# Or run directly
pnpm test
```

## Deployment

Build and publish using Dockflow:

```bash
npx dockflow build
npx dockflow publish
```

## Architecture

```
src/
├── index.ts                    # Express app entry point
├── configuration/
│   └── config.ts               # Environment configuration (SERVER_DOMAIN, ROUTES_TTL)
├── services/
│   ├── RouterAPI.ts            # API endpoint definitions
│   ├── Domain.ts               # Domain business logic
│   ├── Routes.ts               # Redis-backed route management
│   ├── DomainCleanup.ts        # Inactive domain cleanup logic
│   ├── DomainLogger.ts         # Domain event audit logging
│   ├── CertificateAuthority.ts # Private PKI certificate signing
│   └── ExpressAuthenticateMiddleWare.ts
├── store/
│   ├── NslRouterStore.ts       # every read and write of nsl-router
│   ├── mongo.ts                # MongoDB connection and indexes
│   └── scheme.md               # nsl-router document fields
├── redis/
│   └── redisClient.ts          # Redis client configuration
├── library/
│   └── KeyLib.ts               # Ed25519 signature utilities
├── DataBaseDTO/
│   └── DataBaseNSLRouter.ts    # nsl-router data model
└── tests/
    ├── api.spec.ts             # Integration tests
    ├── test-app.ts             # Test app factory
    └── test-helpers.ts         # Test utilities
```

## Route System

Routes are stored in Redis with automatic TTL expiration:
- Routes expire after `ROUTES_TTL_SECONDS` (default: 600 seconds / 10 minutes)
- Agents refresh their routes every ~300 seconds (implicit heartbeat)
- Routes are merged by `ip:port` or `domain:port` key, allowing multiple sources
- `/resolve/v2/:domain` returns `routesTtl` showing seconds until expiration

### Route Types

| Type | Field | Used By | Example |
|------|-------|---------|---------|
| `ip` | `ip` | OpenResty Gateway | `88.187.147.189` |
| `domain` | `domain` | OpenResty Gateway (connects by `ip`) | `88-187-147-189.ip.nsl.sh` |

Domain routes date from the Cloudflare Worker (retired 2026-11-16), which could not fetch IP addresses directly (Cloudflare error 1003) and reached the box by an IP-encoded name (`<app>-<ip>.<IP_ZONE>`, `<app>-<ip>.sslip.io` as the fallback). The gateways now read the route's `ip`; the IP-encoded name stays the route's identity and is what registration validates. The agent registers `<ip>.<IP_ZONE>` routes; `IP_ZONE` comes from this backend's `/version` (`ipZone`, set by `DNS_IP_ZONE`).

### Route Validation

Routes are validated at registration time:
1. Backend tests connectivity to each route (5 second timeout)
2. For HTTPS routes, SSL certificate is verified
3. Only routes that pass validation are stored in Redis
4. Agent receives feedback on which routes were accepted/rejected

This ensures the gateways only receive routes that are known to be reachable.

## Domain Activity Tracking & Cleanup

The system tracks domain activity and automatically cleans up inactive domains:

- **Activity Tracking**: When routes are registered (`POST /routes`), the user's activity is recorded in Redis (sorted set `domains:activity`) with a timestamp.
- **Active Domains**: `GET /domains/active` returns domains with activity within `INACTIVE_DOMAIN_DAYS` (default: 30 days).
- **Automatic Cleanup**: A cron job runs on `CLEANUP_CRON_SCHEDULE` (default: 3 AM daily) to release inactive domains.
- **Unused names**: the same job releases a name held `UNUSED_NAME_DAYS` (default: 90) without a box: one whose box never registered, or whose activity entry was lost with Redis. The days count from the assignment (`createdate`) or the last registration, whichever is later; a name assigned before 3.5.0 has no date, so its countdown starts at the first run. `mesh-cli cleanup` lists them with their release date; `--unused` limits the command to them.
- **Manual Cleanup**: `POST /admin/cleanup` triggers cleanup manually (requires `SERVICE_API_KEY` auth).
- **Purge dead data**: `mesh-cli purge [--apply] [--json]` removes from MongoDB what the backend no longer uses: the fields 2.x left (`_mirroredAt`, `serverDomain`, `ownerUid` when it equals the id) and the records with neither a name nor a key (released before 3.4.0, which deletes the record on release). Dry-run unless `--apply`; run it once after upgrading.
- **Release one name now**: `mesh-cli release <name> [--apply] [--json]` releases one *offline* name without waiting for the end of its `INACTIVE_DOMAIN_DAYS` countdown (same steps as the cleanup, plus its stale routes). Dry-run unless `--apply`; a name whose box registered routes in the last 11 minutes is refused. The admin page's Domains screen runs it as "Release now…".
- **Audit Log**: Domain assignments and releases are logged to `DOMAIN_LOG_PATH`.

**Cleanup Process:**
1. Finds users with no route activity for > `INACTIVE_DOMAIN_DAYS`
2. Clears their `domainName` and `publicKey` in the store (releases the domain)
3. Removes them from Redis activity tracking
4. Logs the release event

**Manual Testing:** See [test/MANUAL_TEST.md](./test/MANUAL_TEST.md) for testing instructions.

## Domain Configuration

The `serverDomain` returned by all API endpoints comes from the `SERVER_DOMAIN` environment variable, not from the database. This allows the same backend to serve different domains (e.g., `nsl.sh` for production, `domain.com` for staging) without database changes.

It is not stored in the record; a `serverDomain` sent to `POST /domain` by an older client is ignored.

## References

- [MongoDB Node.js driver](https://github.com/mongodb/node-mongodb-native)
- [libsodium (Ed25519 signatures)](https://github.com/jedisct1/libsodium.js)
- [ioredis](https://github.com/redis/ioredis)
