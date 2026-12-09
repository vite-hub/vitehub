---
title: Self-host the Console
description: Run the ViteHub Console on your own server from the published Docker image, restrict who can sign in, and link an app to it.
navigation.title: Self-host
navigation.order: 3
navigation.group: Start
icon: i-lucide-server
---

The Console is one container. It runs on Node.js and keeps its data in SQLite. This page takes you from nothing to a running Console with one app linked.

You need a server with Docker, a domain name with TLS, and a GitHub account to create the sign-in app.

## Create the secrets

The Console needs two secrets. Create each one with `openssl rand -hex 32`:

| Variable | Use |
| --- | --- |
| `BETTER_AUTH_SECRET` | Signs sessions. At least 32 characters. |
| `VITEHUB_CONSOLE_SECRET` | Encrypts the private keys of your app links. At least 32 characters. |

::warning
Back up `VITEHUB_CONSOLE_SECRET` in a password manager. If it is lost or changed, the Console cannot open the stored keys. Every team must then link its apps again.
::

## Run the image

The examples use `ghcr.io/vite-hub/console:main`. It runs as the `node` user, listens on port `3000`, and keeps its database in `/data`.

Set `VITEHUB_PUBLIC_URL` to the URL that people open. The server reads it when it starts, so one image works for any URL.

Put the values in a `.env` file. Replace the example URL and both secret values. If you restrict sign-up, set up [GitHub sign-in](#sign-in-with-github) and [the membership policy](#restrict-who-can-sign-up) before you expose the Console.

```sh [.env]
VITEHUB_PUBLIC_URL=https://console.example.com
BETTER_AUTH_SECRET=replace-with-auth-secret
VITEHUB_CONSOLE_SECRET=replace-with-console-secret
VITEHUB_TRUST_PROXY=1
```

### With docker run

```sh
docker run -d --name vitehub-console --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v vitehub-console:/data \
  --env-file .env ghcr.io/vite-hub/console:main
```

### With Compose

Save this `compose.yaml` beside your `.env` file:

```yaml [compose.yaml]
services:
  console:
    image: ghcr.io/vite-hub/console:main
    restart: unless-stopped
    ports:
      - "127.0.0.1:${VITEHUB_CONSOLE_PORT:-3000}:3000"
    env_file: .env
    volumes:
      - console-data:/data
volumes:
  console-data:
```

Then start it:

```sh
docker compose pull
docker compose up -d --no-build
```

Compose publishes the Console on `127.0.0.1:3000`. Set `VITEHUB_CONSOLE_PORT` in `.env` to use another port.

### Upgrade a Console with the old admin columns

When a new image first applies `20261204100915_drop_admin_plugin_columns` to an existing database, startup stops with `DATABASE_MIGRATION_DATA_LOSS` unless you accept the loss. This migration removes the old `role`, `banned`, `ban_reason`, and `ban_expires` fields from users and `impersonated_by` from sessions. It keeps the user and session records. A fresh install does not need this step.

For Compose, pull the image, stop the Console, and copy all of `/data` from the stopped container. Keep the backup private. If the copy fails, do not continue.

```sh
docker compose pull console &&
docker compose stop console &&
mkdir -m 700 console-data-backup &&
docker compose cp console:/data/. ./console-data-backup
```

Check that the dropped fields are not needed before you continue. Add `VITEHUB_DATABASE_ALLOW_DATA_LOSS=20261204100915_drop_admin_plugin_columns` to `.env` to approve only this migration. If the image predates named approvals, use `VITEHUB_DATABASE_ALLOW_DATA_LOSS=1` instead. That setting approves **all** pending migrations, so review them all first. Then run:

```sh
docker compose up -d --no-build --wait --wait-timeout 120 console
```

When the Console is healthy, remove `VITEHUB_DATABASE_ALLOW_DATA_LOSS` from `.env` and recreate the container to clear the approval:

```sh
docker compose up -d --no-build --force-recreate --wait --wait-timeout 120 console
```

If the upgrade fails, stop the Console and remove the setting before you investigate. If you use `docker run` instead of Compose, follow the same sequence: stop the old container, copy `/data` with `docker cp`, use the setting for the first start only, then recreate the container with the same volume and without the setting.

## Put it behind TLS

Send your domain to `127.0.0.1:3000` (or the port you set) through a TLS proxy, such as Caddy or nginx. The examples set `VITEHUB_TRUST_PROXY=1`, so the Console trusts `X-Forwarded-Proto` and `X-Forwarded-Host` from the proxy. Configure the proxy to set these headers and keep the Console port private.

Open `GET /api/health` to check the server. It answers `200` with `{ "ok": true, "commit": ... }` while the server runs. The image runs the same check as its Docker `HEALTHCHECK`.

## Sign in with GitHub

1. In GitHub, go to **Settings**, **Developer settings**, **OAuth Apps**, and create an app.
2. Set the homepage to your Console URL.
3. Set the callback URL to `<console origin>/api/auth/callback/github`, such as `https://console.example.com/api/auth/callback/github`.
4. Add `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` to `.env`. If the Console is already running, [apply the new values](#apply-configuration-changes).

Passkeys work without GitHub, unless you restrict sign-up as described next.

## Restrict who can sign up

By default, anyone who reaches the Console can sign up. To restrict access to a GitHub organization, add `VITEHUB_MEMBERS` to `.env` with the organization's name:

```sh
VITEHUB_MEMBERS=github-org:acme
```

Then only active members of that organization can sign up and sign in:

- GitHub sign-in asks for the `read:org` scope.
- The Console checks the membership again on every sign-in and every 5 minutes in a running session. A person who leaves the organization loses access.
- New accounts cannot start with a passkey. `GET /api/sign-in-methods` answers `"passkeySignUp": false`. A member signs in with GitHub first, then adds a passkey in **Account settings**.
- If your organization restricts OAuth app access, an owner must approve the Console's GitHub OAuth app.

Set the list before people sign up. The list also takes emails, `@<email domain>`, and `github:<account id>`. See [Configure Auth](/docs/auth/configure).

### Apply configuration changes

Compose passes `VITEHUB_MEMBERS` and the GitHub credentials from `.env` to the service. Run `docker compose up -d --no-build` after editing `.env` to apply the new values.

For `docker run`, stop and remove the old container with `docker stop vitehub-console && docker rm vitehub-console`. Run the [same command](#with-docker-run) again with the updated `.env` and the same volume. A restart alone does not apply the new values.

## Keep the data

The database lives in `/data`. Mount a volume there, as the commands above do. Without a volume, the Console loses its teams and links when the container is replaced.

Back up the volume with the secrets. Restore both together.

## Run it on Kubernetes

This example uses one replica, one volume, and one Ingress. It replaces the old pod before starting a new one so two pods do not share the SQLite database.

Before applying the manifest, replace the example hostname, secrets, GitHub client ID, and organization. Create a TLS Secret named `vitehub-console-tls` in the same namespace with a trusted certificate for the Console hostname. If your cluster has no default Ingress class, set `spec.ingressClassName` on the Ingress.

```yaml [console.yaml]
apiVersion: v1
kind: Secret
metadata:
  name: vitehub-console
stringData:
  BETTER_AUTH_SECRET: <secret>
  VITEHUB_CONSOLE_SECRET: <secret>
  GITHUB_CLIENT_SECRET: <secret>
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: vitehub-console-data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 5Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vitehub-console
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels: { app: vitehub-console }
  template:
    metadata:
      labels: { app: vitehub-console }
    spec:
      securityContext:
        fsGroup: 1000
      containers:
        - name: console
          image: ghcr.io/vite-hub/console:main
          imagePullPolicy: Always
          ports:
            - containerPort: 3000
          env:
            - { name: VITEHUB_PUBLIC_URL, value: "https://console.example.com" }
            - { name: VITEHUB_TRUST_PROXY, value: "1" }
            - { name: VITEHUB_MEMBERS, value: "github-org:acme" }
            - { name: GITHUB_CLIENT_ID, value: "<client id>" }
          envFrom:
            - secretRef: { name: vitehub-console }
          readinessProbe:
            httpGet: { path: /api/health, port: 3000 }
          livenessProbe:
            httpGet: { path: /api/health, port: 3000 }
          volumeMounts:
            - { name: data, mountPath: /data }
      volumes:
        - name: data
          persistentVolumeClaim: { claimName: vitehub-console-data }
---
apiVersion: v1
kind: Service
metadata:
  name: vitehub-console
spec:
  selector: { app: vitehub-console }
  ports:
    - port: 80
      targetPort: 3000
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: vitehub-console
spec:
  tls:
    - hosts: [console.example.com]
      secretName: vitehub-console-tls
  rules:
    - host: console.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: vitehub-console, port: { number: 80 } }
```

The pod runs as the `node` user, which has id `1000`. `fsGroup` lets it write to the volume.

## Link an app

1. Open your Console, sign in, and select **Link an app**. Enter the public URL of the app. The Console shows one line:

   ```txt
   VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC=<public key>
   ```

2. Set that key variable on the app's server. To build the app yourself, set [`console.url` in your app config](/docs/console/get-started#self-host-the-console) to your Console's HTTPS origin. To use a prebuilt image, it must already have been built with `console: true` or a `console` options object to enable `/_vitehub/rpc`. If that build does not set `console.url`, set `VITEHUB_CONSOLE_URL` on the app's server to your Console's HTTPS origin. If the build injects the Hosted Comments loader into prerendered pages, it must set `console.url` at build time.
3. If the app runs on Node, set `publicUrl` in its ViteHub config to the app's own origin, without a path. If the build does not set `publicUrl`, you can set `VITEHUB_PUBLIC_URL` on the app's host instead. Keep an existing setting if it already matches the origin you link.
4. Deploy the app, then select **Check connection** in the Console.

The Console calls your app from the container. To link an app on a private address, set `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. Inside the container, `localhost` is the container, not the host.

If the Console runs a signed call to itself, such as for its own Comments, set `VITEHUB_PUBLIC_URL` first. The Console accepts signed calls only for that origin.

## Upgrade

Upgrade the Console before upgrading `@vite-hub/cli`. The new `vitehub whoami`, `vitehub teams list`, and `vitehub apps` commands require a Console image that serves `POST /api/operations/<name>`. Keep the older CLI pinned until the new image is running. It works with both images through the legacy API. If you roll back to an image without the operations endpoint, pin the older CLI again.

1. Back up the `/data` volume.
2. Pull and replace the container. With Docker, run `docker pull ghcr.io/vite-hub/console:main`, then [recreate the container](#apply-configuration-changes). With Compose, run `docker compose pull` and `docker compose up -d --no-build`. On Kubernetes, apply the new image in the manifest or run `kubectl rollout restart deployment/vitehub-console` to pull the current `main` tag.

The server runs the database migrations when it starts. Keep the same secrets. Record the image digest before you upgrade. To roll back, stop the Console, restore the volume backup, and start the previous image by digest. Pin an image digest in production.

## Reference

| Variable | Use |
| --- | --- |
| `VITEHUB_PUBLIC_URL` | Required. The public URL of the Console. |
| `BETTER_AUTH_SECRET` | Required. Signs sessions. |
| `VITEHUB_CONSOLE_SECRET` | Required. Encrypts the keys of app links. |
| `VITEHUB_TRUST_PROXY` | `1` behind a proxy that sends `X-Forwarded-*`. |
| `VITEHUB_MEMBERS` | Who may sign up, such as `github-org:acme`. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub sign-in. |
| `VITEHUB_CONSOLE_ALLOW_PRIVATE` | `true` allows links to private addresses. |
| `PORT`, `HOST` | The listen port and address. The image uses `3000` and `0.0.0.0`. |

The [package README](https://github.com/vite-hub/vitehub/tree/main/packages/console#readme) lists every variable, and covers env values, Cloudflare, and Vercel.
