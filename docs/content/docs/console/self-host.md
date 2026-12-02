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

The image is `ghcr.io/vite-hub/console`. It runs as the `node` user, listens on port `3000`, and keeps its database in `/data`.

| Tag | Meaning |
| --- | --- |
| `latest` | The newest release. |
| `0.7`, `0.7.0` | A release line, or one release. |
| `main` | The main branch. |
| `sha-<commit>` | One commit. |

Set `VITEHUB_PUBLIC_URL` to the URL that people open. The server reads it when it starts, so one image works for any URL.

### With docker run

```sh
docker run -d --name vitehub-console --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v vitehub-console:/data \
  -e VITEHUB_PUBLIC_URL=https://console.example.com \
  -e BETTER_AUTH_SECRET=<secret> -e VITEHUB_CONSOLE_SECRET=<secret> \
  ghcr.io/vite-hub/console:latest
```

### With Compose

Download [`compose.yaml`](https://github.com/vite-hub/vitehub/blob/main/packages/console/compose.yaml) from the `packages/console` folder. Put the values in a `.env` file beside it:

```sh [.env]
VITEHUB_PUBLIC_URL=https://console.example.com
BETTER_AUTH_SECRET=<secret>
VITEHUB_CONSOLE_SECRET=<secret>
```

Then start it:

```sh
docker compose up -d
```

Compose publishes the Console on `127.0.0.1:3000`. Set `VITEHUB_CONSOLE_PORT` to use another port. It fails at start if one of the three variables above is missing. To run another image, set `VITEHUB_CONSOLE_IMAGE`.

## Put it behind TLS

Send your domain to port `3000` through a TLS proxy, such as Caddy, nginx, or an Ingress. Then set `VITEHUB_TRUST_PROXY=1`, so the Console trusts `X-Forwarded-Proto` and `X-Forwarded-Host` from the proxy.

Open `GET /api/health` to check the server. It answers `200` with `{ "ok": true, "commit": ... }` while the server runs. The image runs the same check as its Docker `HEALTHCHECK`.

## Sign in with GitHub

1. In GitHub, go to **Settings**, **Developer settings**, **OAuth Apps**, and create an app.
2. Set the homepage to your Console URL.
3. Set the callback URL to `<console origin>/api/auth/callback/github`, such as `https://console.example.com/api/auth/callback/github`.
4. Pass the client id and a client secret to the container as `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, and restart it.

Passkeys work without GitHub, unless you restrict sign-up as described next.

## Restrict who can sign up

By default, anyone who reaches the Console can sign up. To let in only your company, set `VITEHUB_MEMBERS` to its GitHub organization:

```sh
VITEHUB_MEMBERS=github-org:acme
```

Then only active members of that organization can sign up and sign in:

- GitHub sign-in asks for the `read:org` scope.
- The Console checks the membership again on every sign-in and every 5 minutes in a running session. A person who leaves the organization loses access.
- New accounts cannot start with a passkey. `GET /api/sign-in-methods` answers `"passkeySignUp": false`. A member signs in with GitHub first, then adds a passkey in **Account settings**.
- If your organization restricts OAuth app access, an owner must approve the Console's GitHub OAuth app.

Set the list before people sign up. The list also takes emails, `@<email domain>`, and `github:<account id>`. See [Configure Auth](/docs/auth/configure).

## Keep the data

The database lives in `/data`. Mount a volume there, as the commands above do. Without a volume, the Console loses its teams and links when the container is replaced.

Back up the volume with the secrets. Restore both together.

## Run it on Kubernetes

This example is the smallest setup: one replica, one volume, one Ingress. SQLite allows one writer, so keep `replicas: 1`.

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
          image: ghcr.io/vite-hub/console:0.7.0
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

2. Set that variable on the app's server, and deploy again.
3. Select **Check connection** in the Console.
4. In the app, set `console.url` to the Console origin, so the app's links, Site access, and CLI commands go to your Console and not to `console.vitehub.dev`:

   ```ts [vite.config.ts]
   import { defineConfig } from 'vite'
   import { vitehub } from 'vite-hub'

   export default defineConfig({
     plugins: [vitehub({
       console: { url: 'https://console.example.com' },
     })],
   })
   ```

   The value must be an `https://` origin without a path. For the Nuxt and Nitro setups, see [Get started](/docs/console/get-started#self-host-the-console).

The Console calls your app from the container. To link an app on a private address, set `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. Inside the container, `localhost` is the container, not the host.

If the Console runs a signed call to itself, such as for its own Comments, set `VITEHUB_PUBLIC_URL` first. The Console accepts signed calls only for that origin.

## Upgrade

1. Back up the `/data` volume.
2. Pull the new tag. With Compose, set `VITEHUB_CONSOLE_IMAGE` if you pin a tag, then run `docker compose pull`.
3. Restart the container. With Compose, run `docker compose up -d`.

The server runs the database migrations when it starts. Keep the same secrets. To roll back, restore the volume backup and start the old tag. Pin a release tag, such as `0.7.0`, in production.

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
