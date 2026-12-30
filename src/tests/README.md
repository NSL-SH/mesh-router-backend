# mesh-router-backend Tests

API integration tests for mesh-router-backend using Mocha, Chai, and Supertest.

## Files

| File | Description |
|------|-------------|
| `api.spec.ts` | Main test suite for all API endpoints |
| `test-app.ts` | Express app factory for testing (sets up routes) |
| `test-helpers.ts` | Utility functions for test data management |

## Running Tests

Tests must be run inside Docker (requires Redis and MongoDB, both in the dev stack):

```bash
cd mesh-router-backend/backend-dev
docker compose run --rm mesh-router-backend pnpm test
```

Or if the container is already running:

```bash
docker compose exec mesh-router-backend pnpm test
```

## Test Suites

### Domain API (12 tests)

| Endpoint | Tests |
|----------|-------|
| `GET /available/:domain` | Domain availability, reserved names, validation rules, length limits |
| `GET /domain/:userid` | Retrieve domain info, handle non-existent users |
| `GET /verify/:userid/:sig` | Ed25519 signature verification, invalid signatures, unknown users |

### Routes v2 API (21 tests)

| Endpoint | Tests |
|----------|-------|
| `POST /routes/:userid/:sig` | Register routes (single, multiple, with health checks), TTL refresh, signature rejection, validation errors |
| `DELETE /routes/:userid/:sig` | Delete routes, signature verification |
| `GET /routes/:userid` | Retrieve routes, handle missing routes |
| `GET /resolve/v2/:domain` | Domain resolution, TTL info, case-insensitive lookup |

### Usage API (`usage.spec.ts`)

| Endpoint | Tests |
|----------|-------|
| `POST /usage/:userid/:sig` | Signed report recorded + idempotent, yesterday filed under yesterday, older/malformed dates 400, missing apps 400, bad signature 401, unknown user 404, malformed app names dropped, body uid ignored |

### Owner API (`owner-api.spec.ts`)

| Endpoint | Tests |
|----------|-------|
| `POST /owner/v1/claim` | Claim under a new random id, PROVIDER_STR works on it, replay 409, same key + name no-op under the same id, second name for a key 409, taken name 409, wrong key 401, other server 400, stale ts 401, PROVIDER_STR refused |
| `GET /owner/v1/key/:pubkey` | Finds the id and name of a key, unknown key = empty list, malformed key 400 |
| `POST /owner/v1/rotate` | Old PROVIDER_STR stops verifying and the new one works, the id stays and the new key finds it, new key held by another owner 409, new key must co-sign, dashboard (legacy) owners can rotate |
| `POST /owner/v1/release` | Name freed, wrong key 401 |

Needs Redis and MongoDB, like `api.spec.ts`.

### Email and startup check (`user-email.spec.ts`)

`GET /user/email` answering the record's `email` (404 without one, 401 on a wrong signature), and
the startup check: no `MONGO_URL` or a 2.x `STORE=firestore` stops the start. Needs Redis and MongoDB.

### Unused names (`unused-names.spec.ts`)

The cleanup of names held `UNUSED_NAME_DAYS` without a box: release, countdown start, lost activity
entry, a box registering meanwhile, rename. Needs Redis and MongoDB.

### Store (`store.spec.ts`)

`NslRouterStore.ts` reads and writes (merge / dotted-path / delete semantics, unique `domainName`)
against a throwaway MongoDB (skipped without `MONGO_URL`):

```bash
docker run -d --name store-mongo -p 127.0.0.1:27018:27017 mongo:8.0
pnpm build && MONGO_URL=mongodb://127.0.0.1:27018 MONGO_DB=store-test npx mocha --exit dist/tests/store.spec.js
```

### Guard (`guard.spec.ts`)

Address/range parsing and the public-list parsers (no Redis), then the quorum, escalation,
list building and signature against Redis only (no MongoDB):

```bash
docker run -d --name guard-redis -p 127.0.0.1:16379:6379 redis:7-alpine
pnpm build && REDIS_URL=redis://127.0.0.1:16379 npx mocha --exit dist/tests/guard.spec.js
```

## Test Helpers

### User Management

```typescript
// Generate unique test user ID (alphanumeric, valid as domain)
const userId = generateTestUserId();
// => "testusermkwtms4wddyy87"

// Create user with Ed25519 keypair in the store
const { publicKey, privateKey } = await createTestUser(userId);

// Sign a message for authenticated requests
const signature = await signMessage(privateKey, userId);

// Cleanup
await deleteTestUser(userId);
await cleanupAllTestUsers();  // Deletes all users with "testuser" prefix
```

### Route Management

```typescript
// Get routes from Redis
const routes = await getTestUserRoutes(userId);

// Delete routes
await deleteTestUserRoutes(userId);
await cleanupAllTestRoutes();  // Deletes all test routes from Redis
```

## Environment

Tests use these environment variables (set in `test-app.ts`):

| Variable | Default | Description |
|----------|---------|-------------|
| `SERVER_DOMAIN` | `test.example.com` | Domain suffix for tests |
| `REDIS_URL` | `redis://localhost:6379` | Redis connection (use `redis://redis:6379` in Docker) |
| `MONGO_URL` / `MONGO_DB` | - | MongoDB, the store (the dev stack sets them; use a throwaway database) |

## Test Data Isolation

- All test users are prefixed with `testuser` for easy identification and cleanup
- `beforeEach` creates fresh test data, `afterEach` cleans up
- `before`/`after` hooks handle global cleanup of any leftover test data
- Routes are stored in Redis with keys like `routes:testuser...`

## Adding New Tests

1. Import helpers from `test-helpers.ts`
2. Use `beforeEach`/`afterEach` for test isolation
3. Use `signMessage()` for authenticated endpoints
4. Verify both API response and underlying storage (MongoDB/Redis)

Example:

```typescript
import { generateTestUserId, createTestUser, signMessage, deleteTestUser } from "./test-helpers.js";

describe("My New Endpoint", () => {
  let testUserId: string;
  let testKeys: { publicKey: string; privateKey: string };

  beforeEach(async () => {
    testUserId = generateTestUserId();
    testKeys = await createTestUser(testUserId);
  });

  afterEach(async () => {
    await deleteTestUser(testUserId);
  });

  it("should do something", async () => {
    const signature = await signMessage(testKeys.privateKey, testUserId);

    const response = await request(app)
      .post(`/my-endpoint/${testUserId}/${signature}`)
      .send({ data: "test" })
      .expect(200);

    expect(response.body.success).to.be.true;
  });
});
```
