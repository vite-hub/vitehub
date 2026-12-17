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
    image: ${VITEHUB_CONSOLE_IMAGE:-ghcr.io/vite-hub/console:main}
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

### Open a default team on sign-in

Run `vitehub teams list` as a member of the team. Set `VITEHUB_CONSOLE_DEFAULT_TEAM` in `.env` to the team's ID. Members now open that team when they sign in, even if they belong to several teams.

Invite people to the team as usual. By default, when they sign in from the Console home page with the invited, verified email, they can accept a pending invitation or choose **Not now**.

To skip this prompt, set `VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES=true`. On sign-in, the Console accepts a pending, unexpired invitation to the default team if it matches the person's verified email. They open the team with the role, apps and sections in the invitation. Direct invitation links still ask for confirmation. GitHub organization membership alone grants no team access.

### Apply configuration changes

Compose passes `VITEHUB_MEMBERS`, the default team settings and the GitHub credentials from `.env` to the service. Run `docker compose up -d --no-build` after editing `.env` to apply the new values.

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

Upgrade the Console before upgrading `@vite-hub/cli`. The new `vitehub whoami`, `vitehub teams list`, and `vitehub apps` commands require a Console image that serves `POST /api/operations/<name>`. Keep the older CLI pinned until the new image is running. The answer of this route holds the result in `output` and an error in `failure`, so upgrade the CLI right after the Console: an older CLI that reads `value` prints no result. A CLI that uses only the legacy API works with both images. If you roll back to an image without the operations endpoint, pin the older CLI again.

### Check the candidate

Choose a reviewed image and copy its digest from the registry. Record the current image digest and the expected commit of the candidate. Keep the same `BETTER_AUTH_SECRET`, `VITEHUB_CONSOLE_SECRET` and any env encryption keys. Back them up separately from the volume.

Set `VOLUME` to the Docker volume mounted at `/data`. The candidate reads the migration history without starting the Console or opening its secrets.

```sh
IMAGE='ghcr.io/vite-hub/console@sha256:<digest>'
docker run --rm --mount "type=volume,source=$VOLUME,target=/data,readonly" "$IMAGE" node upgrade-check.mjs
```

If the Console service already sets `VITEHUB_DATABASE_ALLOW_DATA_LOSS`, add `--env "VITEHUB_DATABASE_ALLOW_DATA_LOSS=$APPROVED"` before `"$IMAGE"`. Set `APPROVED` to the exact value the service uses at startup. The Compose upgrade script passes the service's setting to both checks automatically. Approved migrations still appear in `destructive` and count toward reconnections.

Check `pending` and `destructive`. A migration can remove data even when startup permits it. The counts in `reconnect.apps` and `reconnect.mcp` tell you how many app links and MCP connections to set up again. Stop if the command fails. Review `blocked` for unapproved changes or `error` for a problem with the SQLite file or migration history.

### Upgrade with Compose

Use Node.js 24 and Docker Compose with `start --wait` on the Docker host. Use the [upgrade script](https://github.com/vite-hub/vitehub/blob/main/packages/console/scripts/upgrade.mjs) from the reviewed checkout. Both the current image and the candidate must have registry digests and build commits. The script pulls a missing candidate.

Run from the directory of the existing Compose project. The script expects one running `console` service, a named volume at `/data`, and the `image` setting in [With Compose](#with-compose). Keep the same Compose files and configuration throughout the upgrade. Prepare a new directory name on a private disk outside the volume. The parent directory must exist.

::warning
Put the site in maintenance mode. Drain traffic and stop all other writers before you pass `--drained`. The flag confirms you did this. Keep traffic off until you verify the upgrade or rollback. The Console stops during the backup and replacement. A rollback discards writes made after the backup.
::

```sh
BACKUP=/srv/backups/console-$(date -u +%Y%m%dT%H%M%SZ)
node /path/to/packages/console/scripts/upgrade.mjs "$IMAGE" "$BACKUP" --drained
```

The script checks the candidate against the mounted volume, stops the service, saves and compares a tar archive, then repeats the check. It verifies the new container's image, Docker health and the commit returned by `/api/health`. If startup or health fails, it restores the checked archive and the previous image. Keep the whole backup directory private. It contains the database, checksum and rollback information.

Copy the printed `VITEHUB_CONSOLE_IMAGE` line to the project's `.env` file before the next Compose command. Check the commit at `GET /api/health` through your proxy before letting traffic in. Complete any reconnections from the report.

To roll back manually, drain traffic again. Use the original backup directory while the candidate container still exists, running or stopped. The command refuses backups from other containers. It checks the archive before replacing the volume contents. Apply the printed pin to `.env` and check health again.

```sh
node /path/to/packages/console/scripts/upgrade.mjs --rollback "$BACKUP" --drained
```

If recovery stops, keep traffic off. Check the image digest and archive before you retry. If the container has been removed, restore the verified backup to a fresh volume, point the service at it and start the previous digest with the original secrets.

### Upgrade with Docker or Kubernetes

For `docker run`, drain traffic, stop the old container and back up the entire volume outside Docker. Repeat the read-only check on the stopped volume. [Recreate the container](#apply-configuration-changes) with the pinned digest. Verify the commit at `GET /api/health`. On failure, stop the candidate, restore the volume backup and start the previous digest with the original secrets.

For [Kubernetes](#run-it-on-kubernetes), use the same maintenance window and follow these steps.

1. Drain traffic. Scale the Deployment to zero and wait for the pod to exit. Back up the PVC with a snapshot or an independent copy. Confirm you can restore it before proceeding.
2. Run a temporary pod with the candidate image pinned by digest. Mount the PVC at `/data` with `readOnly: true`, set `command: ["node", "upgrade-check.mjs"]` and `restartPolicy: Never`. It needs no Console secrets. Read the report in the pod logs and check that the pod succeeded. Remove the pod.
3. Set the image digest in the Deployment manifest, keep `Recreate` and restore one replica. Run `kubectl rollout status deployment/vitehub-console` and verify the commit at `GET /api/health`.
4. If the upgrade fails, scale back to zero and wait for the pod to exit. Restore the backup to a PVC and update the claim reference and previous digest together. Restore one replica and verify health before reopening traffic. Rolling back only the Deployment leaves the migrated database in place.

On startup, the Console also keeps the three newest SQLite backups under `/data/database/backups/`. It makes one only when a migration is pending. These copies share the volume with the live database.

## Reference

| Variable | Use |
| --- | --- |
| `VITEHUB_PUBLIC_URL` | Required. The public URL of the Console. |
| `BETTER_AUTH_SECRET` | Required. Signs sessions. |
| `VITEHUB_CONSOLE_SECRET` | Required. Encrypts the keys of app links. |
| `VITEHUB_TRUST_PROXY` | `1` behind a proxy that sends `X-Forwarded-*`. |
| `VITEHUB_MEMBERS` | Who may sign up, such as `github-org:acme`. |
| `VITEHUB_CONSOLE_DEFAULT_TEAM` | [Team ID to open for members on sign-in](#open-a-default-team-on-sign-in). |
| `VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES` | `true` accepts matching invitations to the default team on sign-in. Defaults to `false`. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub sign-in. |
| `VITEHUB_CONSOLE_ALLOW_PRIVATE` | `true` allows links to private addresses. |
| `PORT`, `HOST` | The listen port and address. The image uses `3000` and `0.0.0.0`. |

The [package README](https://github.com/vite-hub/vitehub/tree/main/packages/console#readme) lists every variable, and covers env values, Cloudflare, and Vercel.
