# Echo Server (EchoHub) — End-to-End Test Checklist & Verification Playbook

This guide provides a complete **QA checklist** and **step-by-step test methods** to verify every deployment type, runtime, routing path, database engine, security guard, and operational feature of Echo Server.

> **Tip**: Run through Section 0 first to set up test users and tokens, then work top-to-bottom or by subsystem. Use the checkboxes (`- [ ]`) to track test sign-off.

---

## 0. Test Prerequisites & Environment Setup

### 0.1 Core Stack & Service Verification

- [ ] **Core containers running**: Verify `echo-postgres`, `echo-backend`, `echo-router`, and `echo-frontend` are healthy.
- [ ] **Watchdog active** *(Linux/Ubuntu host)*: Verify `echo-watchdog.service` is running and polling every `30s`.
- [ ] **Storage & Docker socket mounted**: Verify `/srv/echo-storage` (or `STORAGE_ROOT`) and `/var/run/docker.sock` (or Windows named pipe) are accessible by `echo-backend`.

```bash
# 1. Check Docker containers
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

# 2. Check Router health
curl -s http://localhost:80/_health
# or directly against router port 8080 if mapped/internal:
docker exec echo-router wget -qO- http://localhost:8080/_health

# 3. Check Watchdog service (Ubuntu host)
sudo systemctl status echo-watchdog
journalctl -u echo-watchdog -n 30 --no-pager

# 4. Check Backend startup logs
docker logs echo-backend --tail 60
```

**Expected Backend Boot Checks**:
- `✓ Storage OK`
- `✓ Docker OK`
- `✓ PostgreSQL OK`
- `✓ AES-256-GCM Encryption Key OK`
- `✓ Ports OK`
- `✓ Mail SMTP OK` *(or informative notice if SMTP is disabled in dev)*

### 0.2 Test Variables & Accounts

Prepare two accounts so you can test both **Super Admin (`is_owner = true`)** and **quota-constrained Developer (`is_owner = false`)** flows:

```bash
export API_BASE="http://localhost:3000/api"
export ROUTER_HTTP="http://localhost:80"      # or http://localhost:8080 depending on compose
export ROUTER_HTTPS="https://localhost:443"   # or https://localhost:8443
export BASE_DOMAIN="devpiyush.in"             # match your DEFAULT_DOMAIN
```

---

## 1. Authentication, Approvals & Security Controls

### Checklist
- [ ] Register a new Developer user (`POST /api/auth/register`)
- [ ] Reserved usernames (e.g. `admin`, `api`, `root`, `www`) are rejected (`400`)
- [ ] Unverified user cannot log in (`403 EMAIL_NOT_VERIFIED`)
- [ ] Resend verification email works (`POST /api/auth/resend-verification`)
- [ ] Email verification succeeds (`GET /api/auth/verify-email?token=...`)
- [ ] Verified but unapproved user gets `403 Your account is awaiting approval`
- [ ] Super Admin sees user in pending queue (`GET /api/server/pending-users`) and approves (`POST /api/server/users/:id/approve`)
- [ ] Approved Developer logs in (`POST /api/auth/login`) and retrieves profile (`GET /api/auth/me`)
- [ ] Forgot password + token validation + reset password flow works (`POST /api/auth/forgot-password` → `GET /api/auth/reset-password/validate` → `PUT /api/auth/reset-password`)
- [ ] Username update issues fresh JWT (`PATCH /api/auth/username`)
- [ ] Query token (`?token=...`) is blocked (`401`) on normal API endpoints (e.g. `GET /api/projects?token=...`) and allowed only on SSE `/logs/live` and file GET `/download` or `/content`
- [ ] Non-owner accessing `/api/server/*` or `/api/admin/*` receives `403`
- [ ] Disabled user (`PATCH /api/admin/users/:id/disable`) is blocked on login and existing JWT calls (`403`)
- [ ] Login rate limiter triggers after 25 failed attempts in 15 minutes (`429`)

### Test Commands
```bash
# Register test developer
curl -s -X POST "$API_BASE/auth/register" \
  -H "Content-Type: application/json" \
  -d '{"username":"qauser1","email":"qauser1@example.com","password":"Password123!"}'

# Login (after verifying email + admin approval)
ADMIN_TOKEN=$(curl -s -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"<ADMIN_EMAIL>","password":"<ADMIN_PASSWORD>"}' | jq -r '.data.token')

DEV_TOKEN=$(curl -s -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"qauser1@example.com","password":"Password123!"}' | jq -r '.data.token')

# Verify query-token block on normal API routes (must return 401)
curl -i "$API_BASE/projects?token=$DEV_TOKEN"

# Verify non-owner blocked from admin routes (must return 403)
curl -i "$API_BASE/server/health" -H "Authorization: Bearer $DEV_TOKEN"
```

---

## 2. Deployment Types & Runtime Test Matrix

Test **every supported `applicationType` and runtime handler** (`node`, `next`, `vite`, `static`, `python`, `custom`, `buildpack`, `go`, `rust`, `bun`, `php`, `ruby`, `java`).

### Reusable Deployment Verification Procedure (Run for Each Test Project)
1. Create the project via UI (**Create New Project**) or `POST /api/projects` with `{ "name": "<name>", "applicationType": "<type>" }`.
2. Upload the minimal files below (via UI File Browser or `POST /api/projects/:id/files`).
3. *(Optional)* Run framework detection: `GET /api/projects/:projectId/detect-framework` and `POST /api/projects/:projectId/apply-detected-preset`.
4. Open a second terminal/tab to watch live SSE logs:
   ```bash
   curl -N "$API_BASE/projects/$PROJECT_ID/logs/live?token=$DEV_TOKEN"
   ```
5. Trigger deploy (`POST /api/projects/$PROJECT_ID/deploy`) and wait for `201`.
6. Check status (`GET /api/projects/$PROJECT_ID/status`) → `running: true`, `port` in `3001–3999`.
7. Verify container exists & resource shields are applied:
   ```bash
   docker ps --filter "name=echoserver-$PROJECT_ID"
   docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.PidsLimit}} {{.HostConfig.SecurityOpt}}' <CONTAINER_NAME>
   # Expected: 268435456 256 [no-new-privileges:true]
   ```
8. Verify HTTP response directly via mapped host port (`curl -i http://127.0.0.1:<HOST_PORT>/`) **and** via `echo-router` after publishing (`Host: <hostname>`).
9. Test lifecycle actions: `stop` → verify unreachable; `start` → verify online; `restart` → verify online.

---

### 2.1 Node.js (`applicationType: "node"` / runtime: `node`)
- [ ] **Build & Run** with `node:22-alpine`, `npm install`, `npm start`, `NODE_ENV=production`
- [ ] **Verify `PORT` injection** and `0.0.0.0` binding
- [ ] **Verify `pnpm` / `yarn` lockfile detection** *(optional second test with `pnpm-lock.yaml`)*

**Minimal Test Files**:
- `package.json`:
```json
{
  "name": "qa-node",
  "version": "1.0.0",
  "scripts": { "start": "node server.js" },
  "dependencies": { "express": "^4.19.2" }
}
```
- `server.js`:
```js
const express = require("express");
const app = express();
const PORT = process.env.PORT || 3000;
app.get("/", (req, res) => res.json({ ok: true, runtime: "node", port: PORT, env: process.env.NODE_ENV }));
app.listen(PORT, "0.0.0.0", () => console.log(`Node listening on ${PORT}`));
```

---

### 2.2 Next.js (`applicationType: "next"` / runtime: `node`)
- [ ] **Build & SSR Run** (`npm install`, `npm run build`, `npm start`, `output_directory: ".next"`)

**Minimal Test Files**:
- `package.json`:
```json
{
  "name": "qa-next",
  "scripts": { "build": "next build", "start": "next start -H 0.0.0.0 -p ${PORT:-3000}" },
  "dependencies": { "next": "14.2.15", "react": "18.3.1", "react-dom": "18.3.1" }
}
```
- `app/page.js`:
```jsx
export default function Home() {
  return <main>Next.js SSR OK</main>;
}
```
- `app/layout.js`:
```jsx
export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>;
}
```

---

### 2.3 Full-Stack / MERN Monorepo (`applicationType: "node"` + Framework Auto-Detect)
- [ ] **Monorepo auto-detection** recognizes `backend/` + `frontend/` (or `install:all` + `build`)
- [ ] **Single-port build & serve** builds frontend assets and serves them from backend Express

**Minimal Test Structure**:
- Root `package.json`:
```json
{
  "name": "qa-monorepo",
  "scripts": {
    "install:all": "cd backend && npm install && cd ../frontend && npm install",
    "build": "cd frontend && mkdir -p dist && cp index.html dist/index.html",
    "start": "node backend/server.js"
  }
}
```
- `frontend/index.html`: `<h1>Monorepo Frontend OK</h1>`
- `backend/package.json`: `{ "name": "backend", "dependencies": { "express": "^4.19.2" } }`
- `backend/server.js`:
```js
const express = require("express");
const path = require("path");
const app = express();
const PORT = process.env.PORT || 3000;
app.get("/api/ping", (req, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, "../frontend/dist")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "../frontend/dist/index.html")));
app.listen(PORT, "0.0.0.0", () => console.log(`Monorepo listening on ${PORT}`));
```
*(Run `GET /api/projects/$PROJECT_ID/detect-framework` and `POST /api/projects/$PROJECT_ID/apply-detected-preset` before deploying.)*

---

### 2.4 Pure Static Website (`applicationType: "static"` / runtime: `static`)
- [ ] **Direct Nginx Alpine build** (no Node build stage) serving on container port `80`
- [ ] **SPA fallback**: Requesting `/non-existent-route` returns `200` with `index.html`
- [ ] **Check `stop()` behavior**: Note that [`static.runtime.js`](./backend/src/services/deployment/runtimes/static.runtime.js) updates DB status to `"stopped"`—verify both API status and actual container state (`docker ps`) after calling `/stop`

**Minimal Test Files**:
- `index.html`:
```html
<!doctype html>
<html><body><h1>Echo Static Site OK</h1><script src="app.js"></script></body></html>
```
- `app.js`: `console.log("Static asset loaded");`

---

### 2.5 Vite / React SPA (`applicationType: "vite"` / runtime: `static`)
- [ ] **Multi-stage build** (`node:22-alpine` builder → `nginx:alpine` server)
- [ ] **Build-time env injection**: Add project env var `VITE_TEST_MSG=HelloEcho` and verify it renders in built bundle
- [ ] **Output directory fallback** when output is in `dist/`

**Minimal Test Files**:
- `package.json`:
```json
{
  "name": "qa-vite",
  "scripts": { "build": "vite build" },
  "devDependencies": { "vite": "^5.4.10" }
}
```
- `index.html`:
```html
<!doctype html>
<html><body><div id="app"></div><script type="module" src="/main.js"></script></body></html>
```
- `main.js`:
```js
document.getElementById("app").textContent = "Vite OK: " + (import.meta.env.VITE_TEST_MSG || "default");
```

---

### 2.6 Python (`applicationType: "python"` / runtime: `python`)
- [ ] **Flask / Generic Python** on `python:3.12-slim` (default port `8000`)
- [ ] **FastAPI / Uvicorn** *(optional second test with `main.py` importing `FastAPI` and auto-detect)*
- [ ] **Django** *(optional check with `manage.py` + `collectstatic`)*

**Minimal Test Files (Flask)**:
- `requirements.txt`:
```text
flask==3.0.3
```
- `app.py`:
```python
import os
from flask import Flask, jsonify
app = Flask(__name__)

@app.route("/")
def index():
    return jsonify(ok=True, runtime="python", port=os.environ.get("PORT"))

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 8000)))
```

---

### 2.7 Custom Dockerfile (`applicationType: "custom"` / runtime: `custom`)
- [ ] **Validation test**: Deploying with an empty `dockerfile` setting returns `400 No Dockerfile has been provided.`
- [ ] **Custom `EXPOSE` port detection**: Set `EXPOSE 4567` in `Dockerfile` and confirm container runs and routes on `4567`

**Minimal Test Files**:
- `index.html`: `<h1>Custom Docker OK</h1>`
- Project Settings (`PUT /api/projects/:id/settings` or UI Settings):
  - `runtime`: `"custom"`
  - `dockerfile`:
```dockerfile
FROM python:3.12-alpine
WORKDIR /app
COPY . .
EXPOSE 4567
CMD ["python3", "-m", "http.server", "4567", "--bind", "0.0.0.0"]
```

---

### 2.8 Smart Buildpack Runtimes (`go`, `rust`, `bun`, `php`, `ruby`, `java`, `buildpack`)

Test each language preset using [`buildpack.runtime.js`](./backend/src/services/deployment/runtimes/buildpack.runtime.js), plus one project created with `applicationType: "buildpack"` to verify auto-detection via [`buildpack.detector.js`](./backend/src/services/deployment/buildpack/buildpack.detector.js).

> **Important Lifecycle Check**: For at least one buildpack project, explicitly test `Stop` → `Start` → `Restart` after initial deployment to verify [`buildpack.runtime.js`](./backend/src/services/deployment/runtimes/buildpack.runtime.js) handles standalone `start(context)` properly.

- [ ] **Go (`applicationType: "go"`)**:
  - `go.mod`:
    ```text
    module qa-go
    go 1.22
    ```
  - `main.go`:
    ```go
    package main
    import ("fmt"; "net/http"; "os")
    func main() {
        port := os.Getenv("PORT"); if port == "" { port = "8080" }
        http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { fmt.Fprintf(w, "Go OK on %s", port) })
        http.ListenAndServe("0.0.0.0:"+port, nil)
    }
    ```

- [ ] **Rust (`applicationType: "rust"`)**:
  - `Cargo.toml`:
    ```toml
    [package]
    name = "app"
    version = "0.1.0"
    edition = "2021"
    ```
  - `src/main.rs` *(tiny TCP HTTP responder requiring zero external crates so Cargo compiles fast)*:
    ```rust
    use std::io::{Read, Write};
    use std::net::TcpListener;
    fn main() {
        let port = std::env::var("PORT").unwrap_or_else(|_| "8080".to_string());
        let listener = TcpListener::bind(format!("0.0.0.0:{}", port)).unwrap();
        for stream in listener.incoming().flatten() {
            let mut s = stream;
            let mut buf = [0; 512];
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\n\r\nRust OK");
        }
    }
    ```

- [ ] **Bun (`applicationType: "bun"`)**:
  - `package.json`: `{ "name": "qa-bun", "scripts": { "start": "bun run index.ts" } }`
  - `bun.lock`: *(empty file or lockfile so detector identifies Bun)*
  - `index.ts`:
    ```ts
    const port = Number(process.env.PORT) || 3000;
    Bun.serve({ port, hostname: "0.0.0.0", fetch: () => new Response("Bun OK") });
    ```

- [ ] **PHP (`applicationType: "php"`)**:
  - `index.php` (runs on Apache port `80`):
    ```php
    <?php echo "PHP OK - Version " . phpversion(); ?>
    ```

- [ ] **Ruby (`applicationType: "ruby"`)**:
  - `Gemfile`:
    ```ruby
    source "https://rubygems.org"
    gem "rack"
    gem "rackup"
    gem "puma"
    ```
  - `config.ru`:
    ```ruby
    run proc { |_env| [200, { "content-type" => "text/plain" }, ["Ruby OK"]] }
    ```

- [ ] **Java (`applicationType: "java"`)**:
  - `pom.xml`:
    ```xml
    <project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
      xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
      <modelVersion>4.0.0</modelVersion>
      <groupId>com.echo</groupId><artifactId>qa-java</artifactId><version>1.0.0</version>
      <properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target></properties>
      <build><plugins><plugin>
        <groupId>org.apache.maven.plugins</groupId><artifactId>maven-jar-plugin</artifactId><version>3.4.1</version>
        <configuration><archive><manifest><mainClass>Main</mainClass></manifest></archive></configuration>
      </plugin></plugins></build>
    </project>
    ```
  - `src/main/java/Main.java`:
    ```java
    import com.sun.net.httpserver.HttpServer;
    import java.net.InetSocketAddress;
    public class Main {
      public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8080"));
        HttpServer s = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 0);
        s.createContext("/", ex -> { byte[] b = "Java OK".getBytes(); ex.sendResponseHeaders(200, b.length); ex.getResponseBody().write(b); ex.close(); });
        s.start();
      }
    }
    ```

- [ ] **Universal Buildpack Auto-Detection (`applicationType: "buildpack"`)**:
  - Create a project with `applicationType: "buildpack"`, upload the Go or Bun files above, deploy, and verify logs state `Smart Buildpack: Detected Go Application` (or `Bun Runtime`).

---

### 2.9 Advanced Deployment Mechanics (Port Detection, Blue-Green, Errors, Rollback & Queue)

- [ ] **Auto Port Detection**:
  - Deploy a Node app that hardcodes listening on `0.0.0.0:4000` (ignoring `process.env.PORT`).
  - Verify deployment logs show `Auto-detected application listening on port 4000` and `deployments.container_port` updates to `4000`, and routing works.
- [ ] **Preflight Validator Checks**:
  - Set `working_directory` to a non-existent folder → deploy fails cleanly (`400`) before Docker build.
  - Set `build_command: "npm run nonexistent"` → deploy fails cleanly (`400`) listing available scripts.
  - Add `.env.example` with `MY_API_KEY=demo` and env var `DATABASE_URL=postgres://localhost:5432/db` → verify preflight warnings appear in deployment logs.
- [ ] **Zero-Downtime Blue-Green Redeploy**:
  - Publish a Node project returning `{"version": 1}`.
  - Start a continuous loop polling the published URL every `0.5s`:
    ```bash
    while true; do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -H "Host: <HOSTNAME>" "$ROUTER_HTTP/"; sleep 0.5; done
    ```
  - Update code to return `{"version": 2}` and trigger `POST /api/projects/$PROJECT_ID/redeploy`.
  - **Pass Criteria**: Zero `502`/`503` responses during build; responses switch cleanly from `version: 1` to `version: 2`, and the old container is removed afterward.
- [ ] **Failed Deploy Preserves Production + Error Explainer**:
  - Introduce a deliberate error (e.g., `process.exit(1)` or missing `package.json` dependency) and redeploy.
  - **Pass Criteria**: New deployment becomes `failed`, logs include a `💡 Recommendation:` from `errorExplainer.service.js`, failed image/container is cleaned up, and the **previous `version: 2` container continues serving traffic**.
- [ ] **One-Click Rollback**:
  - Call `POST /api/projects/$PROJECT_ID/deployments/$OLD_DEPLOYMENT_ID/rollback`.
  - **Pass Criteria**: A container launches from the older deployment image, routing switches back to `version: 1`, and `version: 2` container is removed.
- [ ] **Build Queue Serialization**:
  - With `MAX_CONCURRENT_BUILDS=1`, trigger deploys on two projects simultaneously.
  - **Pass Criteria**: Second project logs `[Resource Shield] Queued for compilation (Position in queue: 1)...` and builds after the first completes.
- [ ] **User Resource Caps & Host Shields**:
  - Test Developer quota caps (`max_projects` default 5, `max_active_projects` default 2, `ram_limit_mb` default 512 MB) → deploying beyond limit returns `403`.

---

## 3. Environment Variables & Encryption at Rest

### Checklist
- [ ] `.env.example` auto-discovery (`GET /api/projects/:id/environment/example`)
- [ ] Create, list, update, delete env vars (`/api/projects/:id/environment`)
- [ ] **Encryption at rest**: Verify PostgreSQL stores `enc:v1:...` ciphertext (not plaintext!)
- [ ] **Runtime injection**: Redeploy and verify container receives decrypted value

```bash
# 1. Create an env var
curl -s -X POST "$API_BASE/projects/$PROJECT_ID/environment" \
  -H "Authorization: Bearer $DEV_TOKEN" -H "Content-Type: application/json" \
  -d '{"key":"SECRET_API_KEY","value":"super_secret_987"}'

# 2. Verify encrypted in PostgreSQL
docker exec echo-postgres psql -U echo_user -d echo_db \
  -c "SELECT variable_key, LEFT(variable_value, 25) FROM environment_variables WHERE project_id='$PROJECT_ID';"
# Expected: variable_value starts with 'enc:v1:'

# 3. Verify decrypted inside running container (after redeploy/start)
curl -s -X POST "$API_BASE/projects/$PROJECT_ID/terminal" \
  -H "Authorization: Bearer $DEV_TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"printenv SECRET_API_KEY"}'
# Expected output: super_secret_987
```

---

## 4. Files IDE, Cloud Storage & Quotas

### Checklist
- [ ] Create file, create folder, edit & save file content (`PUT /api/files/:id/content`), download file
- [ ] Upload `.zip` archive → Extract (`POST /api/projects/:id/files/extract`) → Compress (`POST /api/projects/:id/files/compress`)
- [ ] Search files (`GET /api/projects/:id/files/search?q=...`), copy/cut/paste, rename, bulk download zip
- [ ] Soft delete → list Trash (`GET /api/projects/:id/trash`) → Restore → Permanent delete / Empty trash
- [ ] **Personal Cloud Storage** (`/api/cloud/*`): upload, folder CRUD, copy/cut/paste, trash/restore, search, stats
- [ ] **Cross-transfer**: Export project files to Cloud (`export-to-cloud`) and import back (`import-from-cloud`)
- [ ] **Storage quota accounting**: Confirm `users.used_bytes` increases on upload and decreases on permanent delete (`GET /api/storage/my-stats`)

---

## 5. Git Integration & GitHub Webhooks

### Checklist
- [ ] Validate GitHub URL & branches (`POST /api/projects/:id/git/validate`)
- [ ] Connect repository (`POST /api/projects/:id/git`) and Clone (`POST /api/projects/:id/git/clone`)
- [ ] Inspect Git status (`GET /api/projects/:id/git/status`), commits (`.../commits`), branches (`.../branches`)
- [ ] Switch branch (`POST /api/projects/:id/git/branch`) and verify workspace files update
- [ ] Edit file in Web IDE → view Diff (`GET /api/projects/:id/git/diff`) → Commit (`.../commit`) → Push (`.../push`, with PAT if private/write access)
- [ ] Fetch (`.../fetch`) & Pull (`.../pull`)
- [ ] Connect a **different** repo on the same project → verify `wasReset: true` wipes old files, containers, images, and resets settings
- [ ] Toggle `autoDeploy` (`PATCH /api/projects/:id/git/auto-deploy`) and regenerate webhook secret (`POST /api/projects/:id/git/webhook-secret/regenerate`)

### GitHub Webhook Simulation (Local HMAC Test)
```bash
# Fetch webhook_url & webhook_secret
REPO_INFO=$(curl -s "$API_BASE/projects/$PROJECT_ID/git" -H "Authorization: Bearer $DEV_TOKEN")
WEBHOOK_SECRET=$(echo "$REPO_INFO" | jq -r '.data.webhook_secret')

PAYLOAD='{"ref":"refs/heads/main","after":"1234567890abcdef","head_commit":{"id":"1234567890abcdef","message":"Webhook QA deploy","author":{"name":"QA Bot"}}}'
SIG="sha256=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | sed 's/^.* //')"

# 1. Ping test (200 pong)
curl -i -X POST "$API_BASE/webhooks/github/$PROJECT_ID" -H "X-GitHub-Event: ping" -d '{}'

# 2. Invalid signature test (must return 401)
curl -i -X POST "$API_BASE/webhooks/github/$PROJECT_ID" \
  -H "Content-Type: application/json" -H "X-GitHub-Event: push" \
  -H "X-Hub-Signature-256: sha256=deadbeef" -d "$PAYLOAD"

# 3. Valid push signature test (must return 200 and trigger async deployment)
curl -i -X POST "$API_BASE/webhooks/github/$PROJECT_ID" \
  -H "Content-Type: application/json" -H "X-GitHub-Event: push" \
  -H "X-Hub-Signature-256: $SIG" -d "$PAYLOAD"
```
- [ ] Also test pushing to a non-configured branch (returns `200`, ignored) and with `auto_deploy: false` (returns `200`, ignored)

---

## 6. Managed Databases

Test provisioning, persistence, lifecycle, and teardown across all 4 engines: `postgres`, `redis`, `mysql`, `mongo`.

### Checklist
- [ ] Provision **PostgreSQL** (`engine: "postgres"`) → verify `echo-db-*` container running + `DATABASE_URL` injected into project env
- [ ] Provision **Redis** (`engine: "redis"`) → verify `REDIS_URL` injected + `redis-cli -a <PASS> ping` returns `PONG`
- [ ] Provision **MySQL** (`engine: "mysql"`) → verify `MYSQL_URL` injected + query succeeds
- [ ] Provision **MongoDB** (`engine: "mongo"`) → verify `MONGODB_URI` injected + `mongosh` ping succeeds
- [ ] **Volume persistence**: Write test data → Stop (`POST .../stop`) → Start (`POST .../start`) → verify test data persists
- [ ] **Delete cleanup** (`DELETE /api/projects/:projectId/databases/:databaseId`): Verify container, Docker volume (`docker volume ls`), DB record, and auto-injected env vars are all removed
- [ ] **Container networking verification**: Verify whether an app container reading the auto-injected `localhost` connection string can reach the DB container (documenting if `DOCKER_NETWORK` container hostname vs `localhost` host port is needed in your deployment setup)

```bash
# Provision Redis test instance
curl -s -X POST "$API_BASE/projects/$PROJECT_ID/databases" \
  -H "Authorization: Bearer $DEV_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"qa-cache","engine":"redis"}'
```

---

## 7. Domains, Custom Subdomains, Echo Router, TLS & Analytics

### Checklist
- [ ] **Publish default subdomain** (`POST /api/projects/publication/$PROJECT_ID/publish`) → verify `<username>-<project>.<BASE_DOMAIN>` resolves through `echo-router`
- [ ] **Router error responses**:
  - Unknown host → `404 Domain Not Found` (HTML for `Accept: text/html`, JSON otherwise)
  - Never-deployed project → `503 Project Not Yet Deployed`
  - Stopped project → `503 Application Is Paused`
  - Crashing/unresponsive upstream → `502 Application Unavailable`
- [ ] **Custom Subdomain RBAC & Admin Workflow**:
  - Standard Developer without privilege cannot claim custom subdomain (`403`)
  - Super Admin grants privilege (`PATCH /api/admin/users/:id/subdomain-access` with `{"enabled":true}`)
  - Developer checks availability (`GET /api/projects/publication/check-subdomain?subdomain=qa-custom`) and updates subdomain (`PATCH /api/projects/publication/$PROJECT_ID/subdomain`)
  - Super Admin revokes custom subdomain (`POST /api/admin/projects/:id/revoke-subdomain`) → project reverts automatically to default subdomain and notification email is dispatched
- [ ] **External Custom Domain + SSL** (`POST /api/domains/$PROJECT_ID/custom`):
  - Attach `qa.example.com` → verify certificate row created in `domain_certificates`
  - Verify SSL handshake over SNI (`curl -vk --resolve qa.example.com:443:127.0.0.1 https://qa.example.com/`)
  - Verify ACME challenge responder: insert dummy row in `acme_challenges` and `curl http://localhost:80/.well-known/acme-challenge/<token>`
  - Delete custom domain (`DELETE /api/domains/$PROJECT_ID/custom/:domainId`) → verify `domain_certificates` cleaned up & router returns `404`
- [ ] **WebSocket Proxying**:
  - Deploy a Node WebSocket server (e.g. `ws` on `process.env.PORT`) and connect via `ws://<hostname>/` through `echo-router` (`upgrade` handler)
- [ ] **Unpublish** (`DELETE /api/projects/publication/$PROJECT_ID/publish`) → router immediately returns `404`
- [ ] **HTTP Analytics**:
  - Send 20 HTTP requests (mix of `200`, `404`, `500`) through `echo-router` (or trigger `POST /api/projects/$PROJECT_ID/analytics/simulate`).
  - Wait ~3s for router batch flush, then check `GET /api/projects/$PROJECT_ID/analytics?timeRange=24h` → verify `totalRequests`, `uniqueVisitors`, `avgLatencyMs`, `statusBreakdown`, and `topPaths`.
  - Clear analytics (`DELETE /api/projects/$PROJECT_ID/analytics`) → verify counts reset to `0`.

```bash
# Test Echo Router Host-header routing locally without editing DNS
curl -i -H "Host: qauser1-qa-node.$BASE_DOMAIN" "$ROUTER_HTTP/"

# Test HTTPS SNI certificate served by echo-router
openssl s_client -connect 127.0.0.1:443 -servername "qauser1-qa-node.$BASE_DOMAIN" </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates
```

---

## 8. Web Terminal & Live Logs

### Checklist
- [ ] **Command execution** (`POST /api/projects/$PROJECT_ID/terminal` with `{"command":"uname -a && pwd"}`) returns stdout and `exitCode: 0`
- [ ] **Non-zero exit code** (`{"command":"ls /does-not-exist"}`) returns non-zero `exitCode`
- [ ] **Timeout guard**: `{"command":"sleep 30"}` times out at `25s` and returns `exitCode: 124` with `[Execution timed out after 25 seconds]`
- [ ] **Output truncation guard**: `{"command":"yes A | head -c 400000"}` truncates cleanly at `256 KB` without crashing backend
- [ ] **Terminal rate limit**: Sending > `180` commands within 1 minute returns `429`
- [ ] **Project Logs** (`GET /api/projects/$PROJECT_ID/logs`), **SSE Live Stream** (`/logs/live`), and **Clear Logs** (`DELETE .../logs`)

---

## 9. Super Admin Console, Mailer & Operations

### Checklist
- [ ] **User & Resource Overview**: `GET /api/admin/users`, `GET /api/admin/users/resource-usage`, `PATCH /api/admin/users/:id/limits` (`ramLimitMb`, `maxActiveProjects`, `maxProjects`), `PUT /api/admin/users/:id/quota`
- [ ] **Storage Overview**: `GET /api/storage/overview`, `GET /api/storage/users`, `GET /api/storage/projects`
- [ ] **Server Health** (`GET /api/server/health`): Verify OS CPU/RAM/disk, PostgreSQL latency, Docker engine stats, port pool `3001–3999`, build queue status, and Workload Shield checks
- [ ] **Unified Server Logs** (`GET /api/server/logs`): Filter across `category=all|api|deployments|audit|system|docker` and `level=info|warn|error|success`; verify `?token=` values in URLs are `[REDACTED]`
- [ ] **Maintenance Actions**: `POST /api/server/cleanup-ports` and `POST /api/server/prune-docker`
- [ ] **System Info**: `GET /api/system/docker`, `GET /api/system/outbound-ip`, `GET /api/system/guide`, `GET /api/system/cloudflare/status`
- [ ] **Mailer & Notifications**:
  - `GET /api/admin/mailer/templates` & `/recipients`
  - `POST /api/admin/mailer/preview` & `/test`
  - `POST /api/admin/mailer/send` (broadcast to test subset) & `GET /api/admin/mailer/history`
  - `POST /api/admin/notifications/test`
- [ ] **Account / User Deletion Cleanup**:
  - Delete test project (`DELETE /api/projects/:id`) → verify containers, images, routing, and workspace directory are removed
  - Delete test Developer account (`DELETE /api/admin/users/:id`) → verify all projects, cloud storage, analytics, and user rows are purged

---

## 10. Self-Healing, Watchdog & CI/CD Verification

### Checklist
- [ ] **Runtime Monitor Crash Detection**:
  1. Ensure a project is `running`.
  2. Manually kill its container: `docker kill <CONTAINER_NAME>`.
  3. Wait `10s` and check `GET /api/projects/$PROJECT_ID/status` + deployment logs.
  4. **Expected**: Status becomes `crashed` (not `stopped`) and logs show `[Watchdog] Container stopped running... Marked as crashed.`
- [ ] **Watchdog Core Recovery** *(run on host with `echo-watchdog` active)*:
  1. Stop `echo-router`: `docker stop echo-router`.
  2. Monitor `journalctl -u echo-watchdog -f`.
  3. **Expected**: Within `30–45s`, watchdog detects `echo-router` down, verifies `echo-backend` dependency is running, restarts `echo-router`, and confirms it online.
- [ ] **Watchdog Dependency Ordering**:
  1. Stop both `echo-backend` and `echo-router`.
  2. **Expected**: Watchdog brings up `echo-backend` first (`echo-postgres` already running), waits until running, then queues and starts `echo-router`.
- [ ] **CI/CD Auto-Deploy** *(optional, on live server)*:
  1. Push a harmless commit to `main` (`git commit --allow-empty -m "QA CI/CD check" && git push`).
  2. **Expected**: `.github/workflows/deploy.yml` succeeds on self-hosted runner, containers recreate cleanly, and `postgres_data` + `/srv/echo-storage` persist intact.

---

## Quick Sign-Off Summary

| Area | Status | Notes / Bugs Found |
| :--- | :---: | :--- |
| Auth, Approvals, RBAC & Rate Limits | [ ] | |
| Node / Next / Monorepo Deployments | [ ] | |
| Static / Vite SPA Deployments | [ ] | |
| Python Deployments | [ ] | |
| Custom Dockerfile Deployments | [ ] | |
| Buildpacks (Go, Rust, Bun, PHP, Ruby, Java) | [ ] | |
| Auto Port, Blue-Green, Error Explainer & Rollback | [ ] | |
| Env Encryption, Files IDE & Cloud Storage | [ ] | |
| Git Sync & HMAC Webhooks | [ ] | |
| Managed Databases (Postgres, Redis, MySQL, Mongo) | [ ] | |
| Domains, Subdomains, Router, TLS & Analytics | [ ] | |
| Web Terminal, SSE Logs & Admin Mailer/Health | [ ] | |
| Runtime Monitor, Watchdog & CI/CD | [ ] | |

