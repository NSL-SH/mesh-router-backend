# Data Schema

## MongoDB (src/store/)

MongoDB is the only store (`MONGO_URL`, `MONGO_DB`; since 3.0.0, Firestore is gone). Every read and write
goes through `NslRouterStore.ts`. Up to 2.x the same collection lived in Firestore, next to the Firebase
Auth `users` / `permissions` collections, which this backend no longer reads.

### nsl-router (`_id` = ownerId)
Domain registration data. The type is `NSLRouterData` (`src/DataBaseDTO/DataBaseNSLRouter.ts`), which wins over this list.
The document id is an opaque owner id (`<uid>@yundera.com` for Yundera, one per box with multi-PCS; a random
`k…` id for a key-claimed name, found from its key by `publicKey`; a 2.x Firebase uid for older records), never a
uid itself. Releasing the name (owner, operator or inactivity cleanup) deletes the document.
- `domainName`: string - User's chosen subdomain
- `publicKey`: string - Ed25519 public key for signature verification
- `email`: string (optional) - Owner's email, served by `GET /user/email`; copied from the 2.x Firebase
  accounts. Absent for key owners and operator ids
- `lastRouteRegistration`: string (optional) - ISO timestamp of the last `POST /routes`; also the online indicator
  (replaces the deprecated `lastSeenOnline`)
- `claimedVia`: `owner-api` (optional) - Claimed with an owner key (OwnerAPI.ts); absent = dashboard / operator
- `dns`: object (optional) - Nameserver settings (DnsZones.ts); absent = dormant, auto
  - `live`: boolean - The parent zone delegates `<user>.<zone>` to our nameservers
  - `liveSince`: string - ISO time the zone went live (start of the gateways' fallback-certificate grace)
  - `force`: `auto` | `gateway` | `direct` - What the nameserver answers for the whole user
  - `hostForce`: map of host label → `gateway` | `direct` - Per-host override of `force`
  - `caaAccounts`: string[] - The box's Let's Encrypt account URIs, allowed by the zone's CAA
- `mail`: object (optional) - Mail forwarding of `<domainName>@<serverDomain>` (UserMail.ts); absent = off
  - `target`: string - External address the mail is forwarded to
  - `state`: `pending` | `active` - pending until the link mailed to `target` is clicked
  - `confirmHash` / `confirmExpires`: string (pending only) - sha256 of the confirmation token, expiry (48 h)
  - `updatedAt`: string (optional) - Last change
- `createdate`: string (optional) - ISO time the current name was assigned; for a name assigned before 3.5.0, the first
  cleanup that found no box for it. Counts the days a name is held without a box (`UNUSED_NAME_DAYS`)
- `lastupdate`: string (optional) - Last key rotation through the owner API; audit only, never read

Left over from 2.x and never read, removed by `mesh-cli purge`: `_mirroredAt`, `serverDomain`, `ownerUid` (always the id).

Indexes: `domainName` unique over the documents that hold one (partial: a query must repeat `$type: "string"` to use it), `dns.live`,
`mail.confirmHash` (sparse), `publicKey` (sparse).
Dates written by the 2.x dashboard (Firestore Timestamps) are stored as Dates.

## Redis Keys

### routes:{userId}
Route entries for a user.
- **TTL**: 600 seconds (configurable via ROUTES_TTL_SECONDS)
- **Value**: JSON array of routes
```json
[
  {"ip": "203.0.113.5", "port": 443, "priority": 1, "source": "agent"},
  {"ip": "10.77.0.5", "port": 443, "priority": 2, "source": "tunnel"}
]
```

Route fields:
- `ip`: string - Target IP address
- `port`: number - Target port (1-65535)
- `priority`: number - Route priority (lower = higher priority, 1 = direct, 2 = tunnel)
- `source`: string - Route source identifier (e.g., "agent", "tunnel")
- `healthCheck`: object (optional) - Health check configuration
  - `path`: string - HTTP path for health checks
  - `host`: string (optional) - Host header override

### health:{userId}:{routeHash}
Health check status for a specific route (optional).
- **TTL**: 300 seconds
- **Value**: JSON object
```json
{
  "healthy": true,
  "checkedAt": "2024-01-15T10:30:00Z",
  "failures": 0
}
```

### domain:{domainName} (cache, optional)
Cached domain-to-userId mapping.
- **TTL**: 3600 seconds
- **Value**: userId string
