# app-image.yml

`.github/workflows/app-image.yml` builds an app's image for `linux/amd64` and `linux/arm64`, each on a native runner, runs the app's smoke test on each, and publishes both under one set of tags on GHCR. See the Console caller in [console-image.yml](workflows/console-image.yml).

## What the caller owns

The caller selects the triggers, permissions and image settings.

- **Triggers.** `schedule` or `push` to `main`, `pull_request` with the paths that change the image, and `workflow_call` so the release workflow can run it on a tag.
- **`concurrency`.** Use a fixed group name. The release workflow and the caller share `github.workflow` on release runs.
- **Permissions.** The calling job grants `contents: read` and `packages: write`. GitHub can only narrow what a called workflow gets.
- **The ref.** In ViteHub, call `./.github/workflows/app-image.yml` so the caller and the workflow run at the same commit.

## Update an external caller

Use `vite-hub/vitehub/.github/workflows/app-image.yml@<full commit SHA>`. Pick a ViteHub release that contains the workflow and add its tag as a comment after the SHA, for example `# vX.Y.Z`. To get the commit for a tag in a ViteHub checkout, run `git rev-parse 'vX.Y.Z^{commit}'`. If you need a change before the next release, use its commit on `main` and leave the version comment off.

[Dependabot](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/keeping-your-actions-up-to-date-with-dependabot) can propose updates to reusable workflows. Enable the `github-actions` ecosystem for `/` in the caller. Review changes to the workflow and run the caller’s smoke test on both architectures before you merge an update.

## Inputs

| Input                     | Required | Default      | Meaning                                                                                                     |
| ------------------------- | -------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| `repository`              | yes      |              | The only `owner/name` that builds. Forks and copies skip every job.                                         |
| `image`                   | yes      |              | Such as `ghcr.io/vite-hub/drop`. Its last segment names the local tag (`drop:ci`) and the digest artifacts. |
| `dockerfile`              | no       | `Dockerfile` | Relative to the repository root, which is the build context.                                                |
| `cache-scope`             | no       | `""`         | GitHub Actions cache scope prefix: `console` gives `console-linux-amd64`. Empty gives `linux-amd64`.        |
| `smoke-run`               | yes      |              | Bash that tests the built image. Fail the step to stop publishing.                                          |
| `smoke-working-directory` | no       | `.`          | Where `smoke-run` runs.                                                                                     |
| `node-version`            | no       | `24`         | Node.js for the smoke test.                                                                                 |
| `timeout-minutes`         | no       | `30`         | Limit for each platform's build and smoke test.                                                             |

`smoke-run` gets these variables:

- `LOCAL_IMAGE`: the image this run built, in the local Docker store.
- `IMAGE`: the `image` input.
- `PLATFORM`: `linux/amd64` or `linux/arm64`.
- `PREVIOUS`: `latest` on a `v*` tag, `main` otherwise. A self-hoster upgrades from this tag, so the smoke test can start it first and upgrade it to `LOCAL_IMAGE`.

Every build passes the build argument `VITEHUB_BUILD_COMMIT=<sha>`. A Dockerfile that doesn't declare it ignores it.

## What publishes

Only a `push`, a `schedule` or a `workflow_dispatch` logs in and publishes, including a release workflow's run on its tag. A pull request builds and smoke-tests both platforms with no registry login and no token use beyond checkout.

| Tag             | When                                                          |
| --------------- | ------------------------------------------------------------- |
| `main`          | every publish from the default branch                         |
| `sha-<7 chars>` | every publish                                                 |
| `X.Y.Z`, `X.Y`  | a `vX.Y.Z` tag                                                |
| `latest`        | a `vX.Y.Z` tag without a `-`, so never a prerelease or `main` |

After it publishes, `publish` logs out and reads `sha-<7 chars>` anonymously. The first publication of a new image fails there until someone makes the package public in its GitHub package settings. Rerun the failed job after that.
