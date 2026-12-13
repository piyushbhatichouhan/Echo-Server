# Echo Server (EchoHub) — Working & Architecture Summary

**Echo Server (EchoHub)** is a self-hosted, multi-tenant **Platform-as-a-Service (PaaS)** and container orchestration platform. It allows developers to upload projects or connect GitHub repositories, build isolated Docker images across multiple language runtimes, run workloads behind resource shields with zero-downtime Blue-Green cutovers, provision managed databases, store personal files in cloud storage, and route custom or wildcard domains dynamically with TLS and HTTP telemetry.

---

## 1. High-Level Server Architecture

Defined in [`docker-compose.prod.yml`](./docker-compose.prod.yml), the platform runs four core services on a shared Docker bridge network (`echo-network`), spawns dynamic tenant app and database containers on demand, and relies on host-level `systemd` services for self-healing, CI/CD, and public ingress:

```text
Public Internet ─► Cloudflare Tunnel (cloudflared) / Host Ports (80, 443, 3000, 8080)
                        │
                        ├──► echo-frontend  (Nginx Alpine on 8080:80) ──► React 19 + Vite SPA
                        │
                        ├──► echo-backend   (Express 5 API on 3000:3000) ─► Control Plane, Dockerode, Git, Auth, Cloud
                        │         │  (mounts /var/run/docker.sock + /srv/echo-storage)
                        │         ▼
                        │    echo-postgres  (PostgreSQL 17, internal 5432, volume postgres_data)
                        │         ▲
                        └──► echo-router    (Node http-proxy on 80:8080, 443:8443)
                                  │  (Host-header lookup in DB + dynamic SNI TLS)
                                  ▼
                             Dynamic Tenant Containers on echo-network:
                             • Apps: echoserver-<projectId>-<version> (host ports 3001–3999)
                             • DBs:  echo-db-<slug>-<name>-<ts>       (Postgres, Redis, MySQL, Mongo)

Host Systemd Daemons:
• echo-watchdog (watchdog/index.js) ─► 30s health loop + dependency-ordered container restarts
• actions.runner                    ─► Self-hosted GitHub Actions CI/CD (.github/workflows/deploy.yml)
• cloudflared                       ─► Outbound Cloudflare Tunnel ingress
```

---

## 2. Core Components & Responsibilities

| Component | Key Entry Files | Server Responsibility |
| :--- | :--- | :--- |
| **Backend API & Orchestrator** | [`backend/src/server.js`](./backend/src/server.js), [`backend/src/app.js`](./backend/src/app.js), [`backend/src/routes/index.js`](./backend/src/routes/index.js) | Express 5 REST & SSE control plane on port `3000`. Controls the host Docker engine via `dockerode` (Docker-outside-of-Docker via `/var/run/docker.sock`), manages users/quotas, workspaces, Git/webhooks, deployments, TLS metadata, managed DBs, and admin controls. |
| **Dynamic Edge Router** | [`router/server.js`](./router/server.js), [`router/src/app.js`](./router/src/app.js), [`router/src/proxy.service.js`](./router/src/proxy.service.js) | Standalone HTTP (`8080`), HTTPS (`8443`), and WebSocket reverse proxy built on `http-proxy`. Matches incoming `Host` headers against active `project_domains`, terminates TLS via dynamic SNI, responds to ACME HTTP-01 challenges, and batches HTTP telemetry. |
| **PostgreSQL Database** | [`backend/src/config/database.js`](./backend/src/config/database.js), [`backend/src/startup/validator.js`](./backend/src/startup/validator.js) | Relational store (`echo_db`) for users, quotas, projects, file indexes, encrypted environment variables, deployments/logs, domain mappings, TLS certificates, ACME tokens, HTTP analytics, managed DB records, subdomain requests, and broadcast emails. |
| **Watchdog Daemon** | [`watchdog/index.js`](./watchdog/index.js), [`watchdog/containers.js`](./watchdog/containers.js), [`watchdog/docker.js`](./watchdog/docker.js) | Standalone host Node.js daemon polling `docker ps -a` every `30s`. Alerts on critically low host memory, restarts stopped core containers in dependency order (`echo-postgres` → `echo-backend` → `echo-router` → `echo-frontend`) with circuit breakers, and logs crashed tenant containers. |
| **Frontend Dashboard** | [`frontend/src/routes/AppRouter.jsx`](./frontend/src/routes/AppRouter.jsx), [`frontend/nginx.conf`](./frontend/nginx.conf), [`frontend/Dockerfile`](./frontend/Dockerfile) | React 19 + Vite SPA served by Nginx Alpine (`8080:80`). Provides project management, web code editors (Monaco/CodeMirror), cloud storage UI, live SSE deployment logs, container web terminal, traffic analytics, domain/SSL management, and Super Admin console. |
| **CI/CD Pipeline** | [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) | Triggers on pushes to `main` on a self-hosted runner at `/srv/echo`: syncs repo (`git reset --hard origin/main`), recreates containers via `docker compose -f docker-compose.prod.yml up -d --build --force-recreate`, and prunes dangling images. |

---

## 3. End-to-End Server Workflows

### A. Backend Boot Sequence & Background Workers

When [`backend/src/server.js`](./backend/src/server.js) starts:

1. **Global Process Sentinels**: Registers `uncaughtException` and `unhandledRejection` handlers to record errors in the in-memory server log buffer and dispatch critical admin email alerts.
2. **Database & Startup Validation** ([`backend/src/startup/validator.js`](./backend/src/startup/validator.js)):
   - Retries PostgreSQL connection every 5 seconds until ready.
   - Creates workspace directories (`projects`, `git`, `cloud`, `backups`, `published`, `temp`, `logs`) under `STORAGE_ROOT`.
   - Pings the Docker daemon to verify socket connectivity.
   - Runs idempotent schema alignment (`DO $$ ... $$`) ensuring columns, indexes, and auxiliary tables (`acme_challenges`, `domain_certificates`, `managed_databases`, `password_reset_tokens`, `http_analytics`, `subdomain_requests`, `broadcast_emails`) exist.
   - Verifies the AES-256-GCM encryption key ([`backend/src/utils/crypto.util.js`](./backend/src/utils/crypto.util.js)) and encrypts any legacy plaintext rows in `environment_variables` (`enc:v1:<iv>:<tag>:<ciphertext>`).
   - Releases stale deployment host ports via `cleanupPseudoPorts()` and checks SMTP connectivity ([`backend/src/services/mail.service.js`](./backend/src/services/mail.service.js)).
3. **Middleware & Recurring Workers** ([`backend/src/app.js`](./backend/src/app.js)):
   - Configures `helmet`, domain-aware CORS (allowing `CLIENT_URL`, `FRONTEND_URL`, localhost dev origins, and `DEFAULT_DOMAIN` subdomains), JSON/URL-encoded parsing (`15mb` limit, preserving `req.rawBody` for GitHub HMAC signature checks), API request logging, and rate limiters ([`backend/src/middleware/rateLimit.middleware.js`](./backend/src/middleware/rateLimit.middleware.js)).
   - Starts `npmLogWatcher` ([`backend/src/services/npmLogWatcher.service.js`](./backend/src/services/npmLogWatcher.service.js)) to tail Nginx/router access logs into `http_analytics`.
   - Starts `runtimeMonitor` ([`backend/src/services/runtime-monitor.service.js`](./backend/src/services/runtime-monitor.service.js)) polling running deployments every `5s` and marking unexpectedly dead containers as `crashed` (recording exit codes and OOM kills).
   - Schedules `runUserDeletionJob` ([`backend/src/jobs/userDeletion.job.js`](./backend/src/jobs/userDeletion.job.js), default every `5` minutes) to purge expired accounts and `runDockerPruneJob` ([`backend/src/jobs/dockerPrune.job.js`](./backend/src/jobs/dockerPrune.job.js), default every `6` hours) to prune stopped containers, dangling images, and builder cache.

---

### B. Multi-Tenant Auth, Quotas & Workspaces

- **Registration & Approval Flow** ([`backend/src/services/auth.service.js`](./backend/src/services/auth.service.js), [`backend/src/services/server.service.js`](./backend/src/services/server.service.js)):
  - Registration hashes passwords with `bcrypt`, allocates default storage quota, and emails a 24-hour verification link.
  - Accounts remain `pending` after email verification until approved (`approved` / `rejected`) by the Super Admin (`is_owner`).
  - Protected routes validate Bearer JWTs in [`backend/src/middleware/auth.middleware.js`](./backend/src/middleware/auth.middleware.js), verifying live user flags (`disabled`, `pending_deletion`, `status`). Query-string `?token=` auth is rejected everywhere except SSE `/logs/live` and browser GET `/download` or `/content` routes.
- **Resource & Storage Quotas** ([`backend/src/services/storageAllocation.service.js`](./backend/src/services/storageAllocation.service.js), [`backend/src/services/deployment.service.js`](./backend/src/services/deployment.service.js)):
  - Non-owner accounts are governed by disk quota (`quota_bytes` / `used_bytes`), total project cap (`max_projects`, default `5`), concurrent running deployments (`max_active_projects`, default `2`), and RAM allowance (`ram_limit_mb`, default `512`).
- **Files, Cloud Drive & GitHub Sync**:
  - Project files ([`backend/src/services/file.service.js`](./backend/src/services/file.service.js)) and personal cloud files ([`backend/src/services/cloud.service.js`](./backend/src/services/cloud.service.js)) support uploads, archive extraction/compression, in-browser editing, soft-delete trash, search, and cross-transfer between cloud storage and project workspaces.
  - GitHub integration ([`backend/src/services/git.service.js`](./backend/src/services/git.service.js), [`backend/src/services/workspace.sync.service.js`](./backend/src/services/workspace.sync.service.js)) handles validation, cloning, branch switching, commits, pulls/pushes, diffs, and automatic workspace indexing.
  - GitHub webhooks at `/api/webhooks/github` and `/api/webhooks/github/:projectId` ([`backend/src/controllers/webhook.controller.js`](./backend/src/controllers/webhook.controller.js)) verify `X-Hub-Signature-256` HMAC signatures, match configured branches, and trigger asynchronous deployments when `auto_deploy` is enabled.

---

### C. Build & Zero-Downtime Blue-Green Container Deployment

Deployments orchestrated by [`backend/src/services/deployment.service.js`](./backend/src/services/deployment.service.js) execute through the following pipeline:

1. **Capacity & Preflight Guards**:
   - `assertHostCapacity()` blocks builds if free host memory drops below `MIN_FREE_MEMORY_MB` (default `250 MB`) or free disk drops below `MIN_FREE_DISK_GB` (default `2.5 GB`).
   - `assertUserResourceAllowance()` enforces active-container and RAM allowances.
   - [`preflightValidator.service.js`](./backend/src/services/deployment/preflightValidator.service.js) checks that the working directory exists, validates npm `build_command`/`start_command` scripts against `package.json`, inspects `.env.example`, and emits warnings for `localhost` database strings or missing database env vars.
2. **Runtime Resolution & Smart Buildpacks** ([`runtimeResolver.js`](./backend/src/services/deployment/runtimeResolver.js)):
   - `node` ([`node.runtime.js`](./backend/src/services/deployment/runtimes/node.runtime.js)): Builds on `node:22-alpine` with `pnpm`/`yarn`/`npm`, 2 GB Node build heap (`--max-old-space-size=2048`), and multi-entrypoint startup fallback.
   - `python` ([`python.runtime.js`](./backend/src/services/deployment/runtimes/python.runtime.js)): Builds on `python:3.12-slim` with `pip` (`PIP_BREAK_SYSTEM_PACKAGES=1`) and `requirements.txt` / `pyproject.toml`.
   - `static` ([`static.runtime.js`](./backend/src/services/deployment/runtimes/static.runtime.js)): Runs a multi-stage Node build (`dist`/`build`/etc.) into `nginx:alpine` with SPA `try_files $uri $uri/ /index.html` fallback, or serves pure static HTML directly.
   - `custom` ([`custom.runtime.js`](./backend/src/services/deployment/runtimes/custom.runtime.js)): Builds using the project's user-defined `Dockerfile`.
   - `buildpack` / `go` / `rust` / `bun` / `php` / `ruby` / `java` / `docker` ([`buildpack.runtime.js`](./backend/src/services/deployment/runtimes/buildpack.runtime.js)): Auto-detects language via [`buildpack.detector.js`](./backend/src/services/deployment/buildpack/buildpack.detector.js) and generates multi-stage Dockerfiles via [`dockerfile.generator.js`](./backend/src/services/deployment/buildpack/dockerfile.generator.js).
   - Projects can also run [`frameworkDetector.service.js`](./backend/src/services/frameworkDetector.service.js) to auto-configure presets (including MERN monorepos, Next.js, Vite, Astro, CRA, Django, FastAPI, Go, Rust, Bun, Java, PHP, Ruby).
3. **Queued Docker Image Compilation**:
   - [`build-context.service.js`](./backend/src/services/build-context.service.js) stages project files and normalizes the `Dockerfile`.
   - [`buildQueue.service.js`](./backend/src/services/buildQueue.service.js) serializes image builds (`MAX_CONCURRENT_BUILDS`, default `1`) while broadcasting queue position logs.
   - [`image.service.js`](./backend/src/services/image.service.js) packs the build context with `tar-fs` and builds via Dockerode with a 10-minute timeout (`DOCKER_BUILD_TIMEOUT_MS`).
4. **Hardened Container Execution** ([`container.service.js`](./backend/src/services/container.service.js), [`port.service.js`](./backend/src/services/port.service.js)):
   - Allocates a free host port in `3001–3999`.
   - Creates container `echoserver-<projectId>-<version>` connected to `echo-network` with resource shields:
     - Memory limit: `256 MB` (`CONTAINER_MAX_MEMORY_MB`), reservation `64 MB`, swap `2x` limit
     - CPU quota: `1.5` CPUs (`CONTAINER_MAX_CPUS`)
     - Process limit: `PidsLimit: 256`, `OomScoreAdj: 500`, `SecurityOpt: ["no-new-privileges:true"]`
     - Host binding: `127.0.0.1` (`DOCKER_HOST_BIND_IP`)
     - Decrypted environment variables from PostgreSQL (`environment.repository.js`) injected at runtime.
5. **Health Probes, Auto Port Detection & Cutover**:
   - [`health.service.js`](./backend/src/services/health.service.js) probes candidate URLs (host port, container DNS name, Docker network IP) and reads `/proc/net/tcp` inside the container to auto-detect and update `deployments.container_port` if the app listens on a non-configured port.
   - **Blue-Green Switchover**: The previous container remains online during build and health verification. Only after health checks succeed does `finishDeployment()` mark the new deployment `running`, update router caches (`republishProject`), remove older project containers, and mark previous deployments `stopped`.
   - On failure, `cleanup()` removes only the failed new container/image, leaving production unaffected, while [`errorExplainer.service.js`](./backend/src/services/deployment/errorExplainer.service.js) logs troubleshooting hints. Any prior deployment image can be restored via `rollbackDeployment()`.

---

### D. Dynamic Routing, Zero-Config TLS & Analytics (`echo-router`)

- **Route Lookup & Caching** ([`router/src/router.service.js`](./router/src/router.service.js), [`router/src/router.repository.js`](./router/src/router.repository.js)):
  - Resolves `Host` against active rows in `project_domains` joined to the latest running deployment in `deployments`.
  - Uses an in-memory TTL cache (`10s` positive, `3s` negative) plus immediate backend invalidation via `POST /_cache/invalidate` and `POST /_cache/clear` ([`backend/src/routing/router.client.js`](./backend/src/routing/router.client.js)).
- **HTTP/WebSocket Proxying & Failover** ([`router/src/proxy.service.js`](./router/src/proxy.service.js)):
  - Supports HTTP and WebSocket (`upgrade`) connections.
  - Attempts upstream targets in priority order: `<containerName>:<containerPort>` on `echo-network` (or `127.0.0.1:<hostPort>` when `ROUTER_TARGET=localhost`), falling back to `host.docker.internal`, `172.17.0.1`, and `127.0.0.1`.
  - Serves styled HTML `400`/`404`/`502`/`503` pages to browsers or JSON errors to API clients.
- **Domains, Subdomains & SNI TLS** ([`domain.service.js`](./backend/src/domain/domain.service.js), [`publication.service.js`](./backend/src/publication/publication.service.js), [`ssl.service.js`](./backend/src/services/ssl.service.js)):
  - Supports default subdomains (`<username>-<project>.devpiyush.in`), privileged custom subdomains (with Super Admin approval/revocation and email notifications), and external custom domains (with optional Cloudflare for SaaS registration via [`cloudflare.service.js`](./backend/src/services/cloudflare.service.js)).
  - [`router/server.js`](./router/server.js) resolves TLS certificates dynamically via `SNICallback` from `domain_certificates` (exact match, wildcard fallback, or self-signed RSA-2048 cert generated via [`cert.generator.js`](./router/src/cert.generator.js)) and serves ACME HTTP-01 tokens at `/.well-known/acme-challenge/:token` from `acme_challenges`.
- **Traffic Telemetry**: `echo-router` anonymizes client IPs via SHA-256 and flushes response status, latency, method, path, and bytes sent every `2000ms` (or `50` records) into `http_analytics`, queried by [`analytics.service.js`](./backend/src/services/analytics.service.js).

---

### E. Managed Databases, Live Logs, Terminal & Admin Observability

- **Managed Databases** ([`backend/src/services/managed-database.service.js`](./backend/src/services/managed-database.service.js)): Provisions isolated `echo-db-*` containers with persistent Docker volumes (`512 MB` memory cap) for **PostgreSQL** (`17-alpine`), **Redis** (`7-alpine`), **MySQL** (`8.0`), and **MongoDB** (`7.0`), generating credentials and upserting connection env vars (`DATABASE_URL`, `REDIS_URL`, `MYSQL_URL`, `MONGODB_URI`, etc.) into `environment_variables`.
- **Live SSE Logs & Web Terminal**:
  - `GET /api/projects/:projectId/logs/live` ([`project.controller.js`](./backend/src/controllers/project.controller.js), [`log-stream.service.js`](./backend/src/services/log-stream.service.js)) streams classified build and container `stdout`/`stderr` logs to the browser over Server-Sent Events.
  - `POST /api/projects/:projectId/terminal` ([`container.service.js`](./backend/src/services/container.service.js)) runs shell commands inside the active container via `container.exec` (`sh -c`), capped at a `25s` timeout and `256 KB` output limit.
- **Super Admin Operations**:
  - **Server Health** ([`serverHealth.service.js`](./backend/src/services/serverHealth.service.js)): Reports OS CPU/RAM/disk, PostgreSQL latency/pool stats, Docker engine stats, port utilization (`3001–3999`), and build queue state.
  - **Unified Logs** ([`serverLog.service.js`](./backend/src/services/serverLog.service.js)): Aggregates in-memory API/system logs (`1500` ring buffer), deployment logs, user audit logs, live container logs, and `watchdog/watchdog.log`.
  - **Mailer & Alerts** ([`mailer.service.js`](./backend/src/services/mailer.service.js), [`notification.service.js`](./backend/src/services/notification.service.js)): Provides templated HTML broadcast emails and cooldown-throttled admin alerts for genuine internal 5xx/infrastructure failures (suppressing user build/git errors).

---

## 4. Watchdog Self-Healing Behavior

[`watchdog/index.js`](./watchdog/index.js) runs outside Docker as a host `systemd` daemon (`CHECK_INTERVAL_MS = 30000`):
1. Warns if host free memory drops below `150 MB` or `5%`.
2. Inspects all containers once per cycle (`docker ps -a`).
3. Restarts stopped core services in dependency order defined in [`watchdog/containers.js`](./watchdog/containers.js):
   `echo-postgres` → `echo-backend` → `echo-router` → `echo-frontend`.
4. Tracks consecutive restart failures per service; after `3` consecutive failures, opens a circuit breaker for `5 minutes` before retrying.
5. Scans tenant containers (`echoserver-*` / `echohub-*`) and logs non-zero / abnormal terminations to [`watchdog/watchdog.log`](./watchdog/watchdog.log).

---

## 5. Notable Implementation Nuances Observed

- **Coexisting Legacy Subsystems**: Earlier implementations remain in the repository alongside the active Dockerode + `echo-router` engine, including host-process execution ([`backend/src/runtime/node/NodeRuntime.js`](./backend/src/runtime/node/NodeRuntime.js) and legacy `deploy()` / `project_deployments` in [`backend/src/services/deployment.service.js`](./backend/src/services/deployment.service.js)), Nginx Proxy Manager API routing ([`backend/src/routing/routing.service.js`](./backend/src/routing/routing.service.js), active only when `ENABLE_NPM_ROUTING=true`), and host Nginx adapters ([`backend/src/services/webserver/webserver.service.js`](./backend/src/services/webserver/webserver.service.js)).
- **Static Runtime `stop()`**: Unlike `node`, `python`, `custom`, and `buildpack` runtimes, `stop()` in [`backend/src/services/deployment/runtimes/static.runtime.js`](./backend/src/services/deployment/runtimes/static.runtime.js) updates the database status to `"stopped"` without calling `container.stop()`.
- **Managed DB Connection Host**: [`backend/src/services/managed-database.service.js`](./backend/src/services/managed-database.service.js) generates auto-injected connection strings with `host: "localhost"` and `hostPort`; from inside a separate app container, `localhost` resolves to the app container itself rather than the managed DB container or host.
- **Docs vs. Production Compose Ports**: [`README.md`](./README.md) lists `echo-router` on internal `8080`, whereas [`docker-compose.prod.yml`](./docker-compose.prod.yml) publishes `echo-router` on `80:8080` and `443:8443` and `echo-frontend` on `8080:80`.

