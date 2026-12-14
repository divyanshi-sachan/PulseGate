# ADR-0073: Publishing the gateway image and the CLI

- **Status:** Accepted (implemented; nothing has been published yet)
- **Date:** 2026-12-14
- **Refines:** ADR-0029 (Dockerfile), ADR-0067 (the CLI "is not published").

## Decision
- **Image:** `ghcr.io/divyanshi-sachan/pulsegate`, built from `--target gateway`, platforms `linux/amd64` and
  `linux/arm64`, tags `<version>` (tag without the `v`) and `latest`. Provenance `mode=max` and an SBOM are attached.
  Static OCI labels (title, description, source, licenses) live in the Dockerfile; the workflow adds version and revision.
- **CLI:** npm package `pulsegate` (unscoped), version 0.1.0, Apache-2.0, `engines.node >=24`. It is one bundled ESM file
  (`pulsegate.mjs`, shebang, `bin: pulsegate`) built by `pnpm cli:bundle` (`scripts/build-cli-bundle.ts`, esbuild) into the
  git-ignored `dist-publish/pulsegate/`. `@pulsegate/*` and zod are bundled; a `createRequire` banner serves bundled
  CommonJS dependencies (yaml). Only the bundle, `package.json` and README are published (`files`). The manifest and
  README live in `packages/cli/publish/`; `packages/cli/package.json` stays private.
- **Workflow:** `.github/workflows/release.yml`, triggered only by tags `v*.*.*`. Job `image` pushes to ghcr.io with the
  built-in `GITHUB_TOKEN` (`contents: read`, `packages: write`). Job `cli` runs its steps only when the `NPM_TOKEN` secret
  exists, checks that the tag equals the CLI version, then `npm publish --provenance --access public`. `ci.yml` is unchanged.
- **Action pinning:** actions use major version tags (checkout v4, setup-qemu/buildx/login v3/v3/v3, build-push v6,
  pnpm/action-setup v4, setup-node v4). Full commit SHAs could not be verified offline; pin them once checked online.

## Relation to ADR-0063
Supersedes its "nothing is published to npm in 0.1" line for the CLI only (the other packages stay private) and
narrows the image to the `gateway` target; `mock-upstreams` is not pushed. The workflow does not re-run `pnpm check`;
tag only a commit whose CI is green.

## Owner actions (not automatable)
- Add the `NPM_TOKEN` repository secret (automation token able to publish `pulsegate`); without it the CLI job only prints a notice.
- After the first image push, set the ghcr package visibility to public once in the GitHub UI.
- Pushing a tag is the only trigger; bump `packages/cli/publish/package.template.json` to match before tagging.

## Verified locally
`pnpm cli:bundle`, `npm pack --dry-run` (3 files), installing the tarball into an empty directory and running `--help`,
`init`, `validate`; `docker build --target gateway` for the host platform and `/health` on the operations port inside the
container. The multi-platform build, the push and `npm publish` were not run.
