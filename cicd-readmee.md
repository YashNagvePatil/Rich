# 🚀 CI/CD Pipeline & GitOps Blueprint — Clothing E-Commerce Microservices

> **A deep-dive CI/CD guide for automating builds, security scans, container registries, and zero-downtime Kubernetes deployments for the 4-microservice Clothing Platform (`auth`, `orders`, `admin`, `notification`) + Storefront (`frontend`).**

This document extends [readmee.md](./readmee.md) by showing how your local **Skaffold + Kubernetes** setup translates into a real production **Continuous Integration (CI)** and **Continuous Delivery / Deployment (CD)** pipeline using **GitHub Actions**, **Docker Buildx**, **Trivy**, **GHCR/DockerHub**, and **ArgoCD (GitOps)**.

---

## 📑 Table of Contents

1. [CI/CD High-Level Architecture (HLD)](#-1-cicd-high-level-architecture-hld)
2. [CI/CD Data Flow & Sequence Diagrams](#-2-cicd-data-flow--sequence-diagrams)
3. [Deep CI Concepts (Monorepo Matrix, Caching, Security)](#-3-deep-ci-concepts)
4. [Deep CD Concepts (Deployment Strategies & GitOps)](#-4-deep-cd-concepts)
5. [Secrets Management in CI/CD](#-5-secrets-management-in-cicd)
6. [Complete GitHub Actions Workflow (`ci-cd.yml`)](#-6-complete-github-actions-workflow)
7. [Local Dev (Skaffold) vs Production CI/CD](#-7-local-dev-skaffold-vs-production-cicd)
8. [Rollout & Emergency Rollback Cheat Sheet](#-8-rollout--emergency-rollback-cheat-sheet)

---

## 🏗️ 1. CI/CD High-Level Architecture (HLD)

In a monorepo with **2 parent folders** — `frontend/` and `backend/` (`backend/auth`, `backend/orders`, `backend/admin`, `backend/notification`) — CI/CD ensures **only changed services** are tested, built, scanned, and rolled out without downtime.

```mermaid
flowchart TD
    Dev["Developer Push / Pull Request (GitHub)"]

    subgraph CI["Continuous Integration (GitHub Actions)"]
        Filter["1. Path Filter (Detect Changed Services)"]
        Test["2. Lint, Unit Tests & Integration Tests"]
        Build["3. Docker Buildx (Multi-stage + GHA Cache)"]
        Scan["4. Trivy Security Scan (Fail on CRITICAL CVEs)"]
        Push["5. Push Immutable Image Tag (:git-sha) to Registry"]
    end

    Registry[("Container Registry (GHCR / Docker Hub)")]

    subgraph CD["Continuous Deployment (GitOps / ArgoCD or Kubectl)"]
        GitOpsRepo["K8s Manifests / Helm Values (Tag Updated)"]
        Argo["ArgoCD Controller (In-Cluster Sync Loop)"]
    end

    subgraph K8s["Kubernetes Production Cluster"]
        Rolling["Rolling Update / Canary Rollout"]
        Probes["Wait for Readiness Probe (/_status/readyz)"]
        LivePods["Live Pods (auth, orders, admin, notification)"]
        Rollback["Auto-Rollback to Previous ReplicaSet"]
    end

    Dev --> Filter
    Filter --> Test
    Test --> Build
    Build --> Scan
    Scan --> Push
    Push --> Registry

    Push -->|"Update image tag in k8s/ YAML"| GitOpsRepo
    GitOpsRepo -->|"Watches Repo Changes"| Argo
    Argo -->|"Pulls Image & Applies Manifests"| Rolling
    Registry -->|"kubelet Pulls :git-sha"| Rolling
    Rolling --> Probes
    Probes -->|"200 OK"| LivePods
    Probes -->|"Failed / CrashLoopBackOff"| Rollback
```

---

## 🔄 2. CI/CD Data Flow & Sequence Diagrams

### Flow A: Pull Request vs Main Branch Pipeline

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant GH as GitHub Repo
    participant CI as GitHub Actions Runner
    participant Reg as Container Registry (GHCR)
    participant Argo as ArgoCD (Inside K8s)
    participant K8s as K8s Deployment

    Dev->>GH: Open PR (Modified files in backend/orders/)
    GH->>CI: Trigger PR Checks
    CI->>CI: Path Filter detects ONLY backend/orders/ changed
    CI->>CI: Run npm test + Build orders image (No Push)
    CI-->>GH: PR Check Passed

    Dev->>GH: Merge PR into main
    GH->>CI: Trigger Release Pipeline
    CI->>CI: Build orders:sha-9f8a2b1
    CI->>CI: Run Trivy Vulnerability Scan
    CI->>Reg: Push orders:sha-9f8a2b1
    CI->>GH: Commit new tag in k8s/orders-deployment.yaml

    Argo->>GH: Detects tag change in main
    Argo->>K8s: Apply updated orders-deployment.yaml
    K8s->>Reg: Pull orders:sha-9f8a2b1
    K8s->>K8s: Start New Pod -> Wait for /_status/readyz
    K8s->>K8s: Terminate Old Pod (SIGTERM)
```

---

## ⚙️ 3. Deep CI Concepts

### 1. Path-Based Monorepo Filtering (Don't Rebuild Everything!)
In a microservices monorepo (`frontend/`, `backend/auth/`, `backend/orders/`, `backend/admin/`, `backend/notification/`), if you only edit `backend/orders/src/routes/orders.routes.js`, rebuilding `auth`, `admin`, and `notification` wastes CI time and registry storage.
- **Solution:** Use `dorny/paths-filter` in GitHub Actions to output booleans (`auth: true/false`, `orders: true/false`, etc.) and run a **dynamic matrix job** only for changed folders.

### 2. Immutable Image Tagging (`:<git-sha>` vs `:latest`)
Never deploy `:latest` in Kubernetes production!
- **Why `:latest` breaks K8s:**
  1. If `image: orders:latest` stays the same string in `orders-deployment.yaml`, Kubernetes thinks nothing changed and **skips deploying**.
  2. With `imagePullPolicy: IfNotPresent`, nodes reuse stale cached `:latest` images instead of pulling the new code.
  3. You cannot roll back to "yesterday's `:latest`" because it was overwritten!
- **Solution:** Tag every build with the unique commit SHA (`orders:sha-${{ github.sha }}`). Every build is traceable to the exact line of Git code.

### 3. Docker Buildx Layer Caching in CI
CI runners start fresh (clean VM) on every run, so local Docker cache doesn't exist by default.
- **Solution:** Use `docker/setup-buildx-action` with `cache-from: type=gha` and `cache-to: type=gha,mode=max` so `node_modules` layers are persisted across GitHub Actions runs (reducing build times from 3 minutes to ~15 seconds).

### 4. Container Security Scanning (`Trivy`)
Before pushing an image to your registry, scan the built container image for OS package (Alpine) and npm dependency CVEs:
- `exit-code: "1"` with `severity: "CRITICAL,HIGH"` stops bad/vulnerable builds from ever reaching Kubernetes.

---

## 🚢 4. Deep CD Concepts

### Push-Based CD vs Pull-Based GitOps

| Approach | How It Works | Pros | Cons |
|---|---|---|---|
| **Push-Based CD** (`kubectl apply` / `skaffold deploy` from GitHub Actions) | CI runner logs into K8s cluster using `KUBECONFIG` and pushes manifests | Simple to set up for small projects | Cluster admin credentials (`KUBECONFIG`) sit outside the cluster in GitHub; no drift detection |
| **Pull-Based GitOps** (**ArgoCD** / **FluxCD**) | Agent runs *inside* K8s, watches your `k8s/` folder in Git, and syncs cluster state automatically | Zero external K8s credentials needed; auto-heals manual `kubectl edit` drift; visual UI & instant Git-revert rollback | Requires installing ArgoCD controller in cluster |

### 3 Kubernetes Deployment Strategies

1. **Rolling Update (Default in `Deployment`):**
   ```yaml
   strategy:
     type: RollingUpdate
     rollingUpdate:
       maxSurge: 1        # Spin up 1 extra new pod before killing an old one
       maxUnavailable: 0  # Guarantee 0% capacity drop during deploy!
   ```
   - Best for `auth`, `orders`, `admin`. Relies heavily on an accurate `readinessProbe` (`/_status/readyz`).

2. **Blue-Green Deployment:**
   - Run `orders-v1` (Blue, live) and `orders-v2` (Green, idle) simultaneously.
   - Smoke test Green internally, then flip the `Service` selector from `version: v1` to `version: v2` for an instant cutover (and instant flip back if something fails).

3. **Canary Deployment (Traffic Splitting):**
   - Route **90% traffic** to `orders-v1` and **10% traffic** to `orders-v2` using NGINX Ingress canary annotations (`nginx.ingress.kubernetes.io/canary: "true"`, `canary-weight: "10"`). Monitor error rates before promoting to 100%.

---

## 🔐 5. Secrets Management in CI/CD

Never hardcode secrets in `ci-cd.yml` or commit `k8s/secrets.yaml` to Git!

| Secret Layer | What Goes Here | Best Practice |
|---|---|---|
| **CI Pipeline Secrets** (GitHub Actions Settings) | `GITHUB_TOKEN` (auto-provided for GHCR), `DOCKERHUB_TOKEN`, `KUBECONFIG` | Use **OIDC Federation** (AWS IAM / GCP Workload Identity) instead of static keys whenever possible |
| **Runtime App Secrets** (`AUTH_MONGO_URI`, `JWT_SECRET`, `REDIS_URL`, `RABBITMQ_URL`) | Stored inside Kubernetes `Secret` objects | Local dev: Git-ignored `k8s/secrets.yaml` applied by Skaffold. Prod: **External Secrets Operator (ESO)** or **Bitnami SealedSecrets** (encrypted YAML safe for Git) |

---

## 📄 6. Complete GitHub Actions Workflow

Save this as `.github/workflows/ci-cd.yml` in the root of your repository:

```yaml
name: Clothing Platform CI/CD

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

permissions:
  contents: write   # Needed to commit updated image tags back to k8s/ manifests
  packages: write   # Needed to push Docker images to GHCR

env:
  REGISTRY: ghcr.io
  IMAGE_PREFIX: ${{ github.repository_owner }}/clothing

jobs:
  # 1. Detect which microservices changed in this commit/PR
  changes:
    runs-on: ubuntu-latest
    outputs:
      services: ${{ steps.filter.outputs.changes }}
    steps:
      - uses: actions/checkout@v4
      - uses: dorny/paths-filter@v3
        id: filter
        with:
          filters: |
            auth:
              - 'backend/auth/**'
            orders:
              - 'backend/orders/**'
            admin:
              - 'backend/admin/**'
            notification:
              - 'backend/notification/**'
            frontend:
              - 'frontend/**'

  # 2. Test, Build, Security Scan, and Push ONLY changed services
  build-and-push:
    needs: changes
    if: needs.changes.outputs.services != '[]'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        service: ${{ fromJson(needs.changes.outputs.services) }}

    steps:
      - name: Checkout Code
        uses: actions/checkout@v4

      - name: Resolve Service Directory
        id: path
        run: |
          if [ "${{ matrix.service }}" = "frontend" ]; then
            echo "dir=frontend" >> $GITHUB_OUTPUT
          else
            echo "dir=backend/${{ matrix.service }}" >> $GITHUB_OUTPUT
          fi

      - name: Setup Node.js 22
        uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: "npm"
          cache-dependency-path: "${{ steps.path.outputs.dir }}/package-lock.json"

      - name: Install Dependencies & Run Tests
        working-directory: ./${{ steps.path.outputs.dir }}
        run: |
          npm ci
          npm test --if-present

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to GitHub Container Registry (GHCR)
        if: github.event_name == 'push'
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Build Docker Image (With Layer Cache)
        uses: docker/build-push-action@v6
        with:
          context: ./${{ steps.path.outputs.dir }}
          file: ./${{ steps.path.outputs.dir }}/dockerfile
          load: true
          tags: ${{ env.REGISTRY }}/${{ env.IMAGE_PREFIX }}-${{ matrix.service }}:sha-${{ github.sha }}
          cache-from: type=gha,scope=${{ matrix.service }}
          cache-to: type=gha,mode=max,scope=${{ matrix.service }}

      - name: Run Trivy Vulnerability Scanner
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: ${{ env.REGISTRY }}/${{ env.IMAGE_PREFIX }}-${{ matrix.service }}:sha-${{ github.sha }}
          format: "table"
          exit-code: "1"
          ignore-unfixed: true
          severity: "CRITICAL"

      - name: Push Image to Registry
        if: github.event_name == 'push'
        uses: docker/build-push-action@v6
        with:
          context: ./${{ steps.path.outputs.dir }}
          file: ./${{ steps.path.outputs.dir }}/dockerfile
          push: true
          tags: |
            ${{ env.REGISTRY }}/${{ env.IMAGE_PREFIX }}-${{ matrix.service }}:sha-${{ github.sha }}
            ${{ env.REGISTRY }}/${{ env.IMAGE_PREFIX }}-${{ matrix.service }}:latest
          cache-from: type=gha,scope=${{ matrix.service }}

  # 3. GitOps CD: Update Kubernetes deployment image tags (ArgoCD picks this up!)
  update-k8s-manifests:
    needs: [changes, build-and-push]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Update Image Tags in k8s/ Deployments
        run: |
          SERVICES='${{ needs.changes.outputs.services }}'
          for svc in $(echo "$SERVICES" | jq -r '.[]'); do
            FILE="k8s/${svc}-deployment.yaml"
            if [ -f "$FILE" ]; then
              sed -i "s|image: .*${svc}.*|image: ${{ env.REGISTRY }}/${{ env.IMAGE_PREFIX }}-${svc}:sha-${{ github.sha }}|g" "$FILE"
            fi
          done

      - name: Commit & Push Updated Manifests
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git add k8s/
          git diff --staged --quiet || git commit -m "chore(cd): bump image tags to sha-${{ github.sha }} [skip ci]"
          git push
```

> [!NOTE]
> Notice `[skip ci]` in the final commit message! Without it, pushing the updated `k8s/*.yaml` file would trigger GitHub Actions in an infinite loop.

---

## ⚖️ 7. Local Dev (Skaffold) vs Production CI/CD

| Stage | Local Development (`skaffold dev`) | Production (`GitHub Actions + ArgoCD`) |
|---|---|---|
| **Trigger** | Saving a file locally | Git PR / Merge to `main` |
| **Build Tool** | Local Docker Daemon | GitHub Actions Runner + Buildx GHA Cache |
| **Image Tag** | Content `sha256` hash (`tagPolicy: sha256`) | Git Commit SHA (`sha-${{ github.sha }}`) |
| **Security Scan** | Manual / Optional | Automated Trivy CVE Gate |
| **Deployment** | `skaffold` applies `k8s/*.yaml` directly | ArgoCD watches Git & syncs cluster automatically |
| **Failure Recovery** | `cleanup: true` deletes failed dev deploy | K8s keeps old pods live + `kubectl rollout undo` |

---

## 🛠️ 8. Rollout & Emergency Rollback Cheat Sheet

```powershell
# Watch live rolling update progress for orders-deployment
kubectl rollout status deployment/orders-deployment

# Check deployment revision history
kubectl rollout history deployment/orders-deployment

# Instant rollback to previous working version if a bug slips into production
kubectl rollout undo deployment/orders-deployment

# Rollback to a specific revision number
kubectl rollout undo deployment/orders-deployment --to-revision=2

# Verify all pods are healthy and passing readiness probes
kubectl get pods -o wide
```
