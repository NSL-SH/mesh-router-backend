# mesh-router-backend Development Environment

Docker-based development environment for mesh-router-backend with hot reload and integrated testing.

## Quick Start

### Prerequisites

- Docker and Docker Compose (Redis and MongoDB run as containers of the stack)

### Setup

1. **Configure environment:**
   ```bash
   # Copy the example env file
   cp .env.example .env

   # Edit .env and set your server domain
   # SERVER_DOMAIN=nsl.sh
   ```

2. **Start the development server:**
   ```bash
   # Linux/Mac
   ./start.sh

   # Windows PowerShell
   .\start.ps1
   ```

4. **Access the API:**
   ```
   http://localhost:8192
   ```

## Scripts

| Script | Description |
|--------|-------------|
| `start.sh` / `start.ps1` | Start dev environment with logs |
| `stop.sh` / `stop.ps1` | Stop containers (use `--clean` to remove volumes) |
| `test.sh` / `test.ps1` | Run the test suite |

## Running Tests

```bash
# Linux/Mac
./test.sh

# Windows PowerShell
.\test.ps1

# Or manually
docker compose up -d
docker compose exec mesh-router-backend pnpm test
```

### Test Output

```
IP Registration API
  POST /ip/:userid/:sig
    ✔ should register Host IP with valid signature
    ✔ should reject invalid signature
    ✔ should reject missing hostIp in body
    ✔ should reject invalid IP format
    ✔ should reject non-existent user
    ✔ should accept valid IPv6 address
    ✔ should update existing IP with new value
  GET /resolve/:domain
    ✔ should resolve domain to IP
    ✔ should return 404 for unknown domain
    ✔ should return 404 for domain without IP registered
    ✔ should handle case-insensitive domain lookup

11 passing
```

## Architecture

```
backend-dev/
├── Dockerfile.dev        # Node 22 Alpine + pnpm (thin image)
├── docker-compose.yml    # Service definition with volume mounts
├── entrypoint-dev.sh     # Smart startup script
├── start.sh / start.ps1  # Start dev environment
├── stop.sh / stop.ps1    # Stop dev environment
├── test.sh / test.ps1    # Run tests
├── .env.example          # Environment template
├── .gitignore            # Excludes secrets
└── README.md             # This file
```

## Docker Compose Configuration

### Volumes

| Volume | Purpose |
|--------|---------|
| `..:/app` | Source code (hot reload) |
| `node_modules` | Named volume for dependencies (performance) |
| `pnpm-store` | pnpm cache (faster installs) |
| `../config:/app/config` | Mesh CA (generated if missing) |

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SERVER_DOMAIN` | Server domain suffix for all user domains (e.g., `nsl.sh`) | **Required** |
| `NODE_ENV` | Node environment | `development` |
| `MONGO_URL` / `MONGO_DB` | MongoDB, the store (required) | the `mongo` container, `mesh-router-dev` |

Create a `.env` file from the example:
```bash
cp .env.example .env
# Edit .env and set SERVER_DOMAIN=your-domain.com
```

## Development Workflow

### Hot Reload

The dev server uses `tsc-watch` for automatic TypeScript compilation and restart on file changes:

1. Edit any `.ts` file in `src/`
2. Save the file
3. TypeScript recompiles automatically
4. Server restarts with new code

### Viewing Logs

```bash
# Follow logs
docker compose logs -f

# Last 100 lines
docker compose logs --tail 100
```

### Shell Access

```bash
docker compose exec mesh-router-backend bash
```

### Manual Commands Inside Container

```bash
# Install dependencies
pnpm install

# Build only
pnpm build

# Run tests
pnpm test

# Lint
pnpm lint
```

## API Endpoints

### Domain Management

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/available/:domain` | Public | Check domain availability |
| GET | `/domain/:userid` | Public | Get user's domain info |
| POST | `/domain` | Service key | Register/update domain |
| DELETE | `/domain` | Service key | Delete domain |
| GET | `/verify/:userid/:sig` | Public | Verify domain ownership |

### Routes v2 API (Redis-backed)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/routes/:userid/:sig` | Ed25519 Signature | Register routes for a user |
| GET | `/routes/:userid` | Public | Get routes for a user |
| DELETE | `/routes/:userid/:sig` | Ed25519 Signature | Delete routes for a user |
| GET | `/resolve/v2/:domain` | Public | Resolve domain to routes |

### Example Usage

```bash
# Check domain availability
curl http://localhost:8192/available/myname

# Resolve domain to routes (v2 API)
curl http://localhost:8192/resolve/v2/myname
# Response: {"userId":"abc123","domainName":"myname","serverDomain":"<SERVER_DOMAIN>","routes":[{"ip":"10.77.0.5","port":443,"priority":1}],"routesTtl":580}

# Register routes (requires signature)
curl -X POST http://localhost:8192/routes/{userid}/{signature} \
  -H "Content-Type: application/json" \
  -d '{"routes": [{"ip": "10.77.0.5", "port": 443, "priority": 1}]}'
# Response: {"message":"Routes registered successfully.","routes":[...],"domain":"myname.<SERVER_DOMAIN>"}
```

> **Note:** `serverDomain` in responses comes from the `SERVER_DOMAIN` environment variable.

## Troubleshooting

### Container won't start

1. Check if port 8192 is in use:
   ```bash
   lsof -i :8192  # Linux/Mac
   netstat -ano | findstr 8192  # Windows
   ```

2. Check Docker logs:
   ```bash
   docker compose logs
   ```

### MongoDB errors

1. `MONGO_URL is required`: the backend does not start without MongoDB; check `docker compose ps mongo`
2. `STORE=firestore: Firestore is no longer supported`: remove `STORE` from `.env` (3.0.0)

### Dependencies not installing

```bash
# Clean and reinstall
./stop.sh --clean
./start.sh
```

### TypeScript errors

```bash
# Check compilation manually
docker compose exec mesh-router-backend pnpm build
```

## Cleanup

```bash
# Stop containers, keep volumes (node_modules preserved)
./stop.sh

# Full cleanup (removes node_modules volume)
./stop.sh --clean
```
