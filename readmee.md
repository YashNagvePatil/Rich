# 👕 Cloud-Native Clothing E-Commerce Platform — Microservices, Docker & Kubernetes Blueprint

> **A complete High-Level Design (HLD), Data Flow Design (DFD), and Deep-Dive Docker + Kubernetes architectural guide for building a scalable Clothing E-Commerce Website using the exact same microservices patterns as this capstone project.**

This guide maps a real-world **4-Microservice Clothing Platform** (`auth`, `orders`, `admin`, `notification`) onto a **3-tier cloud-native runtime platform** (Storefront UI + NGINX Ingress Gateway + Kubernetes/RabbitMQ/Redis Backbone) orchestrated with **Docker**, **Kubernetes**, and **Skaffold**.

---

## 📑 Table of Contents

1. [System Overview & 4 Microservices](#-1-system-overview--the-4-microservices)
2. [High-Level Design (HLD)](#-2-high-level-design-hld)
3. [Data Flow Diagrams (DFD - Level 0 & Level 1)](#-3-data-flow-diagrams-dfd)
4. [End-to-End Request & Event Flows](#-4-end-to-end-request--event-flows)
5. [Data & Event Contracts (Database-per-Service)](#-5-data--event-contracts-database-per-service)
6. [Target Repository Structure](#-6-target-repository-structure)
7. [Deep-Dive Docker Concepts (With Production Examples)](#-7-deep-dive-docker-concepts)
8. [Deep-Dive Kubernetes Concepts (With YAML Blueprints)](#-8-deep-dive-kubernetes-concepts)
9. [Skaffold & Kubernetes Command Cheat Sheet](#-9-skaffold--kubernetes-command-cheat-sheet)
10. [CI/CD Pipeline & GitOps Automation](#-10-cicd-pipeline--gitops-automation)

---

## 🧩 1. System Overview & The 4 Microservices

Just like the capstone sandbox platform separates control plane, AI, auth, and notifications into independent containers, this Clothing Website splits responsibilities across **4 independently deployable microservices** sitting behind a unified **Platform Layer**:

| # | Microservice | Port | Responsibility | Database / Store | Scaling Profile |
|---|---|---|---|---|---|
| 1 | **`auth-service`** | `3000` | Signup/Login, Google OAuth2, JWT issuance (`HttpOnly` cookies), RBAC (`customer` vs `admin`), Token verification | MongoDB (`auth` DB) | Medium (Stateless CPU-light) |
| 2 | **`orders-service`** | `3000` | Shopping cart (Redis), Checkout flow, Order creation, Stock validation, Order history & status tracking | MongoDB (`orders` DB) + Redis | High (Burst traffic during flash sales) |
| 3 | **`admin-service`** | `3000` | Clothing catalog CRUD (items, sizes `S/M/L/XL`, colors, images), Inventory stock updates, Order fulfillment (`PACKED` / `SHIPPED`), Store analytics | MongoDB (`catalog` DB) + Redis | Low-Medium (Admin-only traffic) |
| 4 | **`notification-service`** | `4000` | Async background worker consuming RabbitMQ events to send Order Confirmation, Shipping Alerts, and Welcome Emails | RabbitMQ Consumer + Gmail OAuth2 | Independent worker scaling |

### Platform Infrastructure Layer (The 3-Part Backbone)
1. **API Gateway & Routing (`NGINX Ingress Controller`):** Single entry point (`http://localhost`) routing `/api/auth`, `/api/orders`, and `/api/admin` to internal ClusterIP services.
2. **Storefront Client (`frontend`):** React 19 + Vite + Tailwind CSS SPA with Customer Storefront + Admin Dashboard routes.
3. **Async & Cache Backbone (`Redis` + `RabbitMQ`):**
   - **Redis:** Fast product catalog caching, shopping cart sessions, distributed inventory locks (preventing overselling the last hoodie), and rate limiting.
   - **RabbitMQ:** Decouples synchronous user requests from slow tasks (sending emails, generating invoices, updating analytics).

---

## 🏗️ 2. High-Level Design (HLD)

```mermaid
flowchart TD
    Customer["Customer Browser (Storefront UI)"]
    AdminUser["Admin Browser (Admin Dashboard)"]

    subgraph EdgeLayer["Edge & API Gateway Layer (Port 80)"]
        Ingress["NGINX Ingress Controller (k8s/ingress.yaml)"]
    end

    subgraph Microservices["Kubernetes Pod Layer (Stateless Node.js Services)"]
        AuthSvc["auth-service:80"] --> AuthPod["Auth Pods (Port 3000)"]
        OrdersSvc["orders-service:80"] --> OrdersPod["Orders Pods (Port 3000)"]
        AdminSvc["admin-service:80"] --> AdminPod["Admin Pods (Port 3000)"]
        NotifPod["Notification Worker Pods (Port 4000)"]
    end

    subgraph PlatformBackbone["Data, Cache & Event Backbone"]
        Redis[("Redis (Cart, Product Cache, Stock Locks)")]
        RabbitMQ[["RabbitMQ Message Broker (Queues)"]]
        AuthDB[("MongoDB: auth")]
        OrdersDB[("MongoDB: orders")]
        CatalogDB[("MongoDB: catalog")]
    end

    ExternalEmail["External SMTP / Gmail OAuth2"]

    Customer -->|"/api/auth/*"| Ingress
    Customer -->|"/api/orders/*"| Ingress
    Customer -->|"/api/catalog/*"| Ingress
    AdminUser -->|"/api/admin/*"| Ingress

    Ingress -->|"/api/auth"| AuthSvc
    Ingress -->|"/api/orders"| OrdersSvc
    Ingress -->|"/api/admin"| AdminSvc

    AuthPod --> AuthDB
    OrdersPod --> OrdersDB
    AdminPod --> CatalogDB

    OrdersPod <-->|"Cache & Cart"| Redis
    AdminPod <-->|"Invalidate Cache"| Redis
    OrdersPod -->|"Internal HTTP: Reserve Stock"| AdminSvc

    AuthPod -->|"Publish: auth_notification_queue"| RabbitMQ
    OrdersPod -->|"Publish: order_events_queue"| RabbitMQ
    AdminPod -->|"Publish: order_events_queue"| RabbitMQ

    RabbitMQ -->|"Consume Events"| NotifPod
    NotifPod -->|"Send Transactional Email"| ExternalEmail
```

### Key Architectural Decisions in this HLD
- **Database-per-Service Pattern:** `auth-service` never directly queries `orders` DB. Even though MongoDB cluster URL can be shared, each service connects to its own logical database (`/auth`, `/orders`, `/catalog`) so schemas stay decoupled.
- **No Direct Pod-to-Pod IPs:** When `orders-service` needs to verify stock or deduct inventory, it calls `http://admin-service/internal/inventory/reserve` via **Kubernetes CoreDNS**, never a Pod IP (because Pod IPs change on every restart).
- **JWT + Edge/Middleware Verification:** `auth-service` signs JWTs with `JWT_SECRET` (stored in K8s `Secret`). `orders-service` and `admin-service` verify the JWT locally using the shared secret — zero extra network hop per request!

---

## 🔀 3. Data Flow Diagrams (DFD)

### Level 0 DFD (Context Diagram)
Shows the system boundary and how external actors interact with the Clothing Platform.

```mermaid
flowchart LR
    Cust["Customer"] -->|"Browse Items, Login, Place Order"| Sys["Clothing E-Commerce Platform"]
    Sys -->|"Catalog JSON, JWT Cookie, Order Receipt, Emails"| Cust

    Adm["Store Admin"] -->|"Manage Products, Stock, Order Status"| Sys
    Sys -->|"Sales Reports, Inventory Alerts, Order Queue"| Adm

    Sys -->|"OAuth Verification"| Google["Google OAuth2"]
    Google -->|"User Profile & Tokens"| Sys

    Sys -->|"Email Payload"| Mail["Gmail / SMTP Server"]
```

### Level 1 DFD (Internal Process & Data Store Flow)
Breaks down how data moves across processes (`1.0` to `4.0`), data stores (`D1`–`D4`), and event queues (`Q1`–`Q2`).

```mermaid
flowchart TD
    Cust["External: Customer"]
    Adm["External: Store Admin"]

    P1["1.0 Auth & Identity Process (auth-service)"]
    P2["2.0 Order & Checkout Process (orders-service)"]
    P3["3.0 Admin & Catalog Process (admin-service)"]
    P4["4.0 Async Notification Process (notification-service)"]

    D1[("D1: Users DB (MongoDB)")]
    D2[("D2: Orders DB (MongoDB)")]
    D3[("D3: Products & Inventory DB (MongoDB)")]
    D4[("D4: Cart & Catalog Cache (Redis)")]
    Q1[["Q1: auth_notification_queue"]]
    Q2[["Q2: order_events_queue"]]

    Cust -->|"Credentials / OAuth Code"| P1
    P1 <-->|"Read / Create User"| D1
    P1 -->|"Signed JWT Cookie"| Cust
    P1 -->|"User Registered Event"| Q1

    Cust -->|"Add to Cart / Checkout + JWT"| P2
    P2 <-->|"Cart Items & Lock"| D4
    P2 -->|"Check & Deduct Stock"| P3
    P2 <-->|"Save & Fetch Orders"| D2
    P2 -->|"Order Confirmation JSON"| Cust
    P2 -->|"Order Created Event"| Q2

    Adm -->|"Product CRUD / Update Status + Admin JWT"| P3
    P3 <-->|"Update Catalog & Stock"| D3
    P3 -->|"Invalidate Cache"| D4
    P3 <-->|"Update Order Fulfillment"| D2
    P3 -->|"Order Shipped Event"| Q2

    Q1 -->|"Consume Auth Event"| P4
    Q2 -->|"Consume Order Event"| P4
    P4 -->|"Order / Welcome Email"| Cust
```

---

## 🔄 4. End-to-End Request & Event Flows

### Flow A: Customer Checkout & Order Creation (`orders` + `admin` + `notification`)

```mermaid
sequenceDiagram
    actor User as Customer
    participant Ingress as NGINX Ingress
    participant Orders as orders-service
    participant Redis as Redis Cache
    participant Admin as admin-service
    participant Mongo as Orders MongoDB
    participant MQ as RabbitMQ
    participant Notif as notification-service

    User->>Ingress: POST /api/orders/checkout (JWT Cookie)
    Ingress->>Orders: Proxy HTTP :80 -> :3000
    Orders->>Orders: Verify JWT & Extract userId
    Orders->>Redis: GET cart:{userId}
    Redis-->>Orders: Cart Items [{productId, size, qty}]

    Orders->>Admin: POST http://admin-service/internal/stock/reserve
    Admin-->>Orders: 200 OK (Stock Reserved & Price Verified)

    Orders->>Mongo: Save Order {status: "CONFIRMED", total}
    Mongo-->>Orders: Saved Order Document

    Orders->>Redis: DEL cart:{userId}
    Orders->>MQ: Publish to order_events_queue {event: "ORDER_CREATED", email, orderId}
    Orders-->>User: 201 Created (Order Receipt)

    MQ-->>Notif: Deliver Message (channel.consume)
    Notif->>Notif: Render Email & Send via Nodemailer
    Notif->>MQ: channel.ack(msg)
```

### Flow B: Admin Catalog Update & Cache Invalidation

```mermaid
sequenceDiagram
    actor AdminUser as Admin
    participant Ingress as NGINX Ingress
    participant AdminSvc as admin-service
    participant CatalogDB as Catalog MongoDB
    participant Redis as Redis Cache

    AdminUser->>Ingress: PATCH /api/admin/products/123 (Admin JWT)
    Ingress->>AdminSvc: Proxy HTTP :80 -> :3000
    AdminSvc->>AdminSvc: Middleware: verifyJWT + requireRole("admin")
    AdminSvc->>CatalogDB: Update Product Price / Stock
    CatalogDB-->>AdminSvc: Updated Document
    AdminSvc->>Redis: DEL catalog:products:all & product:123
    AdminSvc-->>AdminUser: 200 OK (Updated Product)
```

---

## 🗄️ 5. Data & Event Contracts (Database-per-Service)

```mermaid
erDiagram
    USER {
        ObjectId _id PK
        string googleId
        string email UK
        string name
        string role "customer or admin"
        datetime createdAt
    }

    PRODUCT {
        ObjectId _id PK
        string title
        string category "T-Shirts, Hoodies, Jackets, Jeans"
        number price
        object variants "size -> stock count"
        string[] images
        boolean isActive
    }

    ORDER {
        ObjectId _id PK
        ObjectId userId FK
        array items "productId, title, size, qty, priceAtPurchase"
        number totalAmount
        string status "PENDING, CONFIRMED, PACKED, SHIPPED, DELIVERED, CANCELLED"
        object shippingAddress
        datetime createdAt
    }

    USER ||--o{ ORDER : "places (via userId)"
    PRODUCT ||--o{ ORDER : "snapshot in items"
```

### RabbitMQ Event Payloads
- **Queue `auth_notification_queue`:**
  ```json
  { "event": "USER_LOGIN", "userId": "674a...", "email": "user@example.com", "timestamp": "2026-12-06T09:00:00Z" }
  ```
- **Queue `order_events_queue`:**
  ```json
  { "event": "ORDER_SHIPPED", "orderId": "ord_991", "email": "user@example.com", "trackingCode": "TRK-88412" }
  ```

---

## 📁 6. Target Repository Structure

Organized cleanly around **2 main parent folders** — **`frontend/`** (all client UI) and **`backend/`** (all 4 microservices) — plus **`k8s/`** and root **`skaffold.yaml`** for Kubernetes orchestration:

```text
clothing-platform/
├── skaffold.yaml                      ← Builds & deploys frontend + all backend/* services
├── .gitignore                         ← Ignores .env, node_modules, and k8s/secrets.yaml
├── .github/
│   └── workflows/
│       └── ci-cd.yml                  ← Monorepo CI/CD pipeline (GitHub Actions)
│
├── frontend/                          ← Parent Folder 1: Client Application (React 19 + Vite)
│   ├── dockerfile                     ← Multi-stage Vite build + Nginx static server
│   ├── .dockerignore
│   ├── package.json
│   ├── vite.config.js                 ← Proxies /api -> http://localhost (NGINX Ingress)
│   └── src/
│       ├── pages/                     ← Storefront, Cart, Checkout, Admin Dashboard
│       ├── components/                ← Shared UI components
│       └── api/                       ← API clients (/api/auth, /api/orders, /api/admin)
│
├── backend/                           ← Parent Folder 2: All 4 Microservices
│   ├── auth/                          ← Service 1: Auth & RBAC (Port 3000)
│   │   ├── dockerfile
│   │   ├── .dockerignore
│   │   ├── package.json
│   │   ├── server.js
│   │   └── src/
│   │       ├── app.js
│   │       ├── config/ (db.js, mq.js)
│   │       ├── models/user.model.js
│   │       └── routes/auth.routes.js
│   │
│   ├── orders/                        ← Service 2: User Orders & Cart (Port 3000)
│   │   ├── dockerfile
│   │   ├── .dockerignore
│   │   ├── package.json
│   │   ├── server.js
│   │   └── src/
│   │       ├── app.js
│   │       ├── config/ (db.js, redis.js, mq.js)
│   │       ├── middleware/auth.middleware.js
│   │       ├── models/order.model.js
│   │       └── routes/orders.routes.js
│   │
│   ├── admin/                         ← Service 3: Admin Management & Catalog (Port 3000)
│   │   ├── dockerfile
│   │   ├── .dockerignore
│   │   ├── package.json
│   │   ├── server.js
│   │   └── src/
│   │       ├── app.js
│   │       ├── config/ (db.js, redis.js, mq.js)
│   │       ├── middleware/requireAdmin.js
│   │       ├── models/product.model.js
│   │       └── routes/admin.routes.js
│   │
│   └── notification/                  ← Service 4: Async Email Worker (Port 4000)
│       ├── dockerfile
│       ├── .dockerignore
│       ├── package.json
│       ├── server.js
│       └── src/
│           ├── app.js
│           ├── mq.js
│           └── email.js
│
└── k8s/                               ← Kubernetes Manifests (Infrastructure & Routing)
    ├── secrets.yaml                   ← Local secrets (Git-ignored!)
    ├── secrets.yaml.example           ← Template committed to Git
    ├── ingress.yaml                   ← NGINX Ingress Gateway rules
    ├── frontend-deployment.yaml / frontend-service.yaml
    ├── auth-deployment.yaml / auth-service.yaml
    ├── orders-deployment.yaml / orders-service.yaml
    ├── admin-deployment.yaml / admin-service.yaml
    └── notification-deployment.yaml / notification-service.yaml
```

> [!TIP]
> **Why this structure works best:** Every developer knows immediately where UI code lives (`frontend/`) vs server microservices (`backend/<service>/`), while each microservice inside `backend/` still stays **100% isolated** with its own `package.json`, `dockerfile`, database connection, and Kubernetes Deployment. Root `k8s/` and `skaffold.yaml` sit outside both because they wire `frontend` and `backend/*` together at runtime.

---

## 🐳 7. Deep-Dive Docker Concepts

Understanding Docker internals prevents slow builds, huge image sizes, and broken Kubernetes shutdowns.

### 1. Layer Caching & Build Context
Docker builds images top-to-bottom as stacked read-only layers. If a layer changes, **every layer below it invalidates cache**.
- **Rule:** Copy `package*.json` and run `npm ci` **before** `COPY . .`. That way, editing `src/app.js` reuses the cached `node_modules` layer instead of reinstalling npm packages every time!
- **`.dockerignore` is mandatory:** Always exclude `node_modules`, `.git`, and `.env` so Docker doesn't copy Windows/host native binaries into an Alpine Linux container or leak secrets into image layers.

### 2. Multi-Stage Builds (Smaller & Safer Images)
Separates build dependencies (`devDependencies`, TypeScript/Vite compilers) from the production runtime image:

```dockerfile
# Stage 1: Install dependencies cleanly
FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# Stage 2: Minimal runtime image
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Run as non-root user for container security
USER node

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .

EXPOSE 3000
CMD ["node", "server.js"]
```

### 3. `CMD` Exec Form vs Shell Form (PID 1 & Graceful Shutdown)
- **Always use Exec Form:** `CMD ["node", "server.js"]` — runs `node` directly as **PID 1**.
- **Avoid Shell Form:** `CMD node server.js` — spawns `/bin/sh -c` as PID 1, which often **swallows `SIGTERM`** signals!
- **Why this matters in Kubernetes:** When K8s scales down a pod or performs a rolling update, it sends `SIGTERM` to PID 1 and waits `30s` (`terminationGracePeriodSeconds`) before force-killing (`SIGKILL`). With Exec Form, your Express server can catch `SIGTERM`, finish in-flight checkout requests, close MongoDB/RabbitMQ connections, and exit cleanly with zero dropped orders.

### 4. Container Networking (`0.0.0.0` vs `127.0.0.1`)
Inside a container, `127.0.0.1` means **only inside that single container**. Kubernetes `Service` traffic arrives on the Pod's virtual network interface (`eth0`), so Express/Vite **must listen on `0.0.0.0`** (Express `app.listen(3000)` does this by default; Vite needs `host: '0.0.0.0'`).

---

## ☸️ 8. Deep-Dive Kubernetes Concepts

### 1. Pods, Deployments & Rolling Updates
- Never create bare Pods for stateless APIs (`auth`, `orders`, `admin`, `notification`); always wrap them in a **`Deployment`**.
- **Zero-Downtime Deploys:** A `Deployment` uses a `RollingUpdate` strategy by default (`maxSurge: 25%`, `maxUnavailable: 25%`): it starts a new Pod, waits for its `readinessProbe` to pass, routes traffic to it, and only then sends `SIGTERM` to the old Pod.

### 2. Services (`ClusterIP`) & Label Selector Matching (AND Logic)
A Kubernetes `Service` provides a **stable virtual IP and DNS name** (`orders-service.default.svc.cluster.local`, shortened to `http://orders-service`) across ephemeral Pods.
- **Exact Match Rule:** `spec.selector` uses **AND logic** — every label listed in `service.spec.selector` must exist on the Pod's `metadata.labels`.
- **Port Mapping Rule:**
  - `port: 80` = Port other services/Ingress call (`http://orders-service`)
  - `targetPort: 3000` = Port your Node.js app listens on inside the container! *(Mismatch here causes `Connection Refused`.)*

### 3. Probes: `livenessProbe` vs `readinessProbe`
Understanding the difference prevents cascading outages:
- **`readinessProbe` (`/_status/readyz`):** *"Should this Pod receive user traffic right now?"* If Redis or MongoDB is temporarily disconnected during startup, return `503` here so NGINX Ingress stops sending traffic to this Pod until it recovers — **without restarting it**.
- **`livenessProbe` (`/_status/healthz`):** *"Is the Node.js event loop deadlocked/frozen?"* Should only return `200 OK` if the process is alive. If it fails repeatedly, `kubelet` **kills and restarts** the container.
- *Tip:* Use `startupProbe` if a service takes >30s to warm up, rather than making `initialDelaySeconds` huge on liveness.

### 4. Resource `requests`, `limits` & `OOMKilled`
```yaml
resources:
  requests:
    cpu: "100m"      # Guaranteed CPU share for scheduler placement
    memory: "128Mi"  # Guaranteed RAM
  limits:
    cpu: "500m"      # Throttled if exceeded (never killed for CPU)
    memory: "256Mi"  # Hard cap -> kernel kills pod with OOMKilled (Exit 137) if exceeded!
```
- **Horizontal Pod Autoscaler (HPA):** During a clothing flash sale, configure an HPA on `orders-deployment` (e.g., scale from `2` to `10` replicas when average CPU > `70%`). HPA requires `resources.requests` to calculate utilization!

### 5. NGINX Ingress Controller (Single-Door Gateway)
```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: clothing-ingress
  annotations:
    nginx.ingress.kubernetes.io/proxy-read-timeout: "120"
spec:
  ingressClassName: nginx
  rules:
    - http:
        paths:
          - path: /api/auth
            pathType: Prefix
            backend:
              service:
                name: auth-service
                port:
                  number: 80
          - path: /api/orders
            pathType: Prefix
            backend:
              service:
                name: orders-service
                port:
                  number: 80
          - path: /api/admin
            pathType: Prefix
            backend:
              service:
                name: admin-service
                port:
                  number: 80
```

### 6. Secrets Management & Security
- Store sensitive credentials (`AUTH_MONGO_URI`, `ORDERS_MONGO_URI`, `CATALOG_MONGO_URI`, `REDIS_URL`, `RABBITMQ_URL`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`) in a `Secret` manifest using `stringData` (auto-base64-encoded by K8s).
- Inject them into Deployments via `secretKeyRef` or `envFrom`.
- **Git Hygiene:** Always keep `k8s/secrets.yaml` in `.gitignore` and commit `k8s/secrets.yaml.example` with dummy placeholders. In production, use **External Secrets Operator (AWS Secrets Manager / Vault)** or **SealedSecrets**.

### 7. NetworkPolicies & RBAC (Zero-Trust Cluster)
- **RBAC (`ServiceAccount` + `Role`):** Only grant K8s API permissions to pods that strictly need them. Business services (`auth`, `orders`, `admin`, `notification`) need **zero** K8s API access (`automountServiceAccountToken: false`).
- **NetworkPolicy:** Restrict `admin-service` internal endpoints (`/internal/*`) so only Pods with label `app: orders` can call them — blocking direct external or unauthorized pod access.

---

## 🚀 9. Skaffold & Kubernetes Command Cheat Sheet

### Sample `skaffold.yaml` (Wired to `frontend/` & `backend/*`)
Place this at the repository root so Skaffold builds each folder into its own image and deploys `k8s/`:

```yaml
apiVersion: skaffold/v4beta11
kind: Config
metadata:
  name: clothing-platform
build:
  local:
    push: false
  tagPolicy:
    sha256: {}
  artifacts:
    - image: clothing-frontend
      context: frontend
      docker:
        dockerfile: dockerfile
    - image: clothing-auth
      context: backend/auth
      docker:
        dockerfile: dockerfile
    - image: clothing-orders
      context: backend/orders
      docker:
        dockerfile: dockerfile
    - image: clothing-admin
      context: backend/admin
      docker:
        dockerfile: dockerfile
    - image: clothing-notification
      context: backend/notification
      docker:
        dockerfile: dockerfile
manifests:
  rawYaml:
    - k8s/*.yaml
```

### How Skaffold Works (`skaffold.yaml`)
1. **Tagging:** Computes `sha256` hash of each service directory (`frontend/`, `backend/auth/`, `backend/orders/`, `backend/admin/`, `backend/notification/`).
2. **Build:** Rebuilds only changed Docker images (reusing cache for unchanged services).
3. **Deploy:** Applies `k8s/secrets.yaml` first, then Deployments, Services, and Ingress.
4. **Watch & Sync:** Streams pod logs to your terminal and triggers rolling updates on code changes.
5. **Cleanup Behavior:** If *any* deployment fails to stabilize, `skaffold dev` cleans up all resources from that run (`cleanup: true`) to avoid leaving a half-broken cluster.

---

### Essential Skaffold Commands
```powershell
# 1. Start local dev loop (build images, deploy to K8s, stream logs, watch file changes)
skaffold dev

# 2. Start dev loop with automatic port-forwarding to local ports
skaffold dev --port-forward

# 3. Single one-time build & deploy (no file watching, stays running after exit)
skaffold run

# 4. Build all Docker images only (without deploying to Kubernetes)
skaffold build

# 5. Delete everything Skaffold deployed from your Kubernetes cluster
skaffold delete

# 6. Debug skaffold.yaml configuration and verify build/deploy context paths
skaffold diagnose
```

---

### Essential Kubernetes (`minikube` & `kubectl`) Commands
```powershell
# --- Cluster & Ingress Setup ---
minikube start                                  # Start local Kubernetes cluster
minikube addons enable ingress                  # Enable NGINX Ingress Controller
minikube tunnel                                 # Expose LoadBalancer/Ingress on localhost:80 (Run as Admin)
kubectl cluster-info                            # Verify API server is reachable
kubectl get nodes                               # Check node status (Ready)

# --- Apply & Inspect Resources ---
kubectl apply -f k8s/secrets.yaml               # Apply secrets manually
kubectl apply -f k8s/                           # Apply all K8s manifests manually
kubectl get all                                 # List pods, services, deployments, replicasets
kubectl get pods -w                             # Watch pods live as they start/restart
kubectl get svc                                 # List ClusterIP services and ports
kubectl get ingress                             # Check Ingress host/paths/address

# --- Debugging & Logs ---
kubectl logs -f <pod-name>                      # Stream logs from a specific pod
kubectl logs -f deploy/orders-deployment        # Stream logs by Deployment name
kubectl logs <pod-name> --previous              # View logs from crashed container before restart
kubectl describe pod <pod-name>                 # Inspect events, probe failures, OOMKilled, image errors
kubectl exec -it <pod-name> -- sh               # Open interactive shell inside a running container

# --- Port-Forwarding & Rollouts ---
kubectl port-forward svc/orders-service 3002:80 # Test orders-service directly on http://localhost:3002
kubectl rollout status deploy/auth-deployment   # Watch rolling update status
kubectl rollout restart deploy/auth-deployment  # Restart pods (e.g., after updating secrets.yaml)
kubectl rollout undo deploy/auth-deployment     # Roll back to previous working revision
kubectl delete pod <pod-name>                   # Force recreate a stuck pod
```

---

### Real-World Debugging Playbook

| Symptom / Error | Root Cause | Fix |
|---|---|---|
| `CrashLoopBackOff` (Exit Code 1) | Missing `CMD` in Dockerfile, wrong import path, missing env secret, or top-level `await` crashing when DB/MQ/Redis is unreachable | Check `kubectl logs <pod>` -> fix `CMD ["node", "server.js"]`, wrap external connections in `try/catch` |
| `ERR_CONNECTION_REFUSED` on `localhost:80` | `targetPort` mismatch in Service YAML, `minikube tunnel` not running, or frontend dev server (`5173`) stopped | Match `targetPort` to container port (`3000`), run `minikube tunnel` in Admin PowerShell |
| `failed calling webhook validate.nginx.ingress.kubernetes.io` | `ingress-nginx-controller` pod just restarted or isn't ready | Wait for `kubectl get pods -n ingress-nginx` to show `1/1 Running` (or recreate controller pod) |
| `OOMKilled` (Exit Code 137) | Container exceeded `resources.limits.memory` | Increase memory limit (e.g., `256Mi` -> `512Mi`) or fix memory leak |
| `Redirect URI mismatch` (Google OAuth) | `http://` vs `https://` or port mismatch in Google Cloud Console | Register exact `http://localhost/api/auth/google/callback` and `http://localhost:5173/api/auth/google/callback` |
| `kubectl` refuses connection (`127.0.0.1:<port>`) | Local K8s cluster (Minikube / Docker Desktop) is stopped | Run `minikube start` or restart Docker Desktop Kubernetes and verify with `kubectl get nodes` |

---

### ✅ Recommended Build Order (Step-by-Step)
1. **Start with `k8s/secrets.yaml` + `k8s/secrets.yaml.example`** and `.gitignore`.
2. **Build `backend/auth`** (`/_status/healthz`, `/_status/readyz`, JWT cookie login, RBAC roles).
3. **Build `backend/admin`** (Product Catalog CRUD + `/internal/stock/reserve` endpoint).
4. **Build `backend/orders`** (Redis Cart + Stock Reserve call + MongoDB Order save + RabbitMQ publish).
5. **Build `backend/notification`** (RabbitMQ `channel.consume` + Nodemailer email worker).
6. **Build `frontend/`** (React + Vite storefront calling `/api/*` via Ingress proxy).
7. **Wire `k8s/ingress.yaml` & `skaffold.yaml`**, then run `skaffold dev` and test end-to-end flows!

---

## 🔁 10. CI/CD Pipeline & GitOps Automation

Once local development works cleanly with Skaffold, production deployments follow an automated **CI/CD + GitOps** pipeline:

```mermaid
flowchart LR
    GitPush["Git Push / PR"] --> Filter["Path Filter (Changed Services Only)"]
    Filter --> TestBuild["Test + Docker Buildx + Trivy Scan"]
    TestBuild --> Registry["Push :git-sha to GHCR"]
    Registry --> ManifestBump["Update k8s/*-deployment.yaml Tag"]
    ManifestBump --> ArgoCD["ArgoCD GitOps Sync"]
    ArgoCD --> Rollout["K8s Rolling Update + Readiness Check"]
```

- **Monorepo Efficiency:** Only the folders modified (`frontend/`, `backend/auth/`, `backend/orders/`, `backend/admin/`, `backend/notification/`) get rebuilt.
- **Immutable Releases:** Every Docker image uses a `:sha-<commit>` tag instead of `:latest` so Kubernetes Rolling Updates and `kubectl rollout undo` stay deterministic.
- **Full Deep-Dive Guide + Ready-to-Use GitHub Actions Workflow:** Read **[cicd-readmee.md](./cicd-readmee.md)** for the complete HLD, sequence diagrams, Blue-Green/Canary strategies, Trivy scanning, and `.github/workflows/ci-cd.yml` template.
