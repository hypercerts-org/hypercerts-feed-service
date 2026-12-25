# Releasing

This repository uses Changesets to version the private `@hypercerts/views-service` package and create GitHub Releases. The package is private and is never published to npm. Releases are not coupled to deployment.

## Contributors

Add a Changeset when a pull request affects application behavior, runtime configuration, the public contract, supported runtime versions, service deployment, or operator procedures. This includes changes to feed selection, filtering, pagination, hydration, request parameters, responses, and public errors:

```bash
npm run changeset
```

Commit the generated `.changeset/*.md` file with the pull request. Local development tools, tests, behavior-preserving internal refactors, documentation-only corrections, and repository or CI maintenance with no service or operator impact do not need a Changeset. CI does not infer semantic release impact; contributors and reviewers must apply this policy during review. When a pull request includes an added or modified fragment, CI runs `changeset status` to reject malformed release metadata before merge. `.changeset/README.md` is documentation, not a fragment.

## Maintainers

1. Merge a normal pull request into `main` after CI passes.
2. A push to `main` with pending Changesets creates or updates one pull request from `changeset-release/main` titled **Release**. That pull request updates `package.json`, `package-lock.json`, and `CHANGELOG.md`.
3. GitHub creates CI runs for the automation-owned Release pull request in an approval-required state. A maintainer with write access must select **Approve workflows to run** in the pull request merge box. Do not merge the Release pull request until its full CI run passes, including the disposable PostgreSQL integration tests.
4. Review and merge **Release**. The release workflow checks out the exact merge commit, installs dependencies without implicit lifecycle scripts, explicitly rebuilds required native dependencies, and reruns type-checking, unit tests, PostgreSQL integration tests, and the production build.
5. After validation, the workflow checks whether the derived tag and GitHub Release already both exist. It does nothing when both exist and fails when only one exists.
6. When neither exists, the workflow publishes any changed `org.hypercerts.view.*` Lexicons from the `Release` environment (see below), then creates the tag and GitHub Release from the generated changelog. A failed publication (for example a missing DNS record or app password) stops the run before tagging; fix the cause and re-run the job. It does not publish to npm or deploy the service.

## Publishing `org.hypercerts.view.*` Lexicons

The Release workflow publishes only the six `org.hypercerts.view.*` Lexicons owned by this repository: the shared `defs`, `getFeed`, `getFeedSkeleton`, and `describeViews`, plus the per-feed `certifiedNetwork` and `followingActivity` Lexicons under `views/*/lexicon.json`. It does not publish vendored `app.bsky.*`/`com.atproto.*` Lexicons or delete network-only records.

Configuration lives in `scripts/publish-lexicons.mjs`: authority DID `did:plc:s4puetfspot742ai7y4otuel`, PDS `https://lionsmane.us-east.host.bsky.network`, collection `com.atproto.lexicon.schema`, and DNS name `_lexicon.view.hypercerts.org` in the `hypercerts.org` Cloudflare zone.

Before the first publication, an operator must add these one-time items in GitHub settings and DNS:

- Cloudflare TXT record in the `hypercerts.org` zone: `_lexicon.view.hypercerts.org` with value `did=did:plc:s4puetfspot742ai7y4otuel`. Verify against the authoritative nameserver: `dig +short TXT _lexicon.view.hypercerts.org @albert.ns.cloudflare.com`. Public resolvers may have cached the missing record for up to 30 minutes; the workflow queries Cloudflare's nameservers directly and is not blocked by that cache.
- An app password for `did:plc:s4puetfspot742ai7y4otuel` stored as the `HYPERCERTS_VIEW_LEXICON_APP_PASSWORD` secret in the `Release` environment. The workflow uses it only to create an AT Protocol session and write changed records; it never prints the password or token.

The `publish` job uses the shared `release-publish` concurrency group (with `queue: max`) so only one release validates and publishes at a time and pending releases are retained. Inside that lock, the workflow runs `node scripts/publish-lexicons.mjs publish` only for a version with no tag or GitHub Release. `scripts/check-release-freshness.mjs` skips Lexicon publication when a newer stable `vX.Y.Z` tag exists or `main`'s `package.json` version is newer, ignoring prerelease and non-version tags. The publisher verifies the authoritative `_lexicon.view.hypercerts.org` TXT record first, writes all changed records in one `com.atproto.repo.applyWrites` commit guarded by `swapCommit` (so creates cannot overwrite existing records and concurrent edits fail the whole batch), then verifies every owned record with `getRecord`, including on a no-op retry. To preview without credentials or writes, run `node scripts/publish-lexicons.mjs plan` locally. Unchanged releases log a no-op and skip DNS preflight and authentication.

The repository setting **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** must be enabled so the version workflow can create or update **Release**.

GitHub API operations in the workflow use the automatically provided `GITHUB_TOKEN`; Lexicon publication also uses the `HYPERCERTS_VIEW_LEXICON_APP_PASSWORD` secret in the `Release` environment. Current GitHub behavior creates `pull_request` workflow runs for automation-created or updated pull requests in an approval-required state. Using an organization-owned GitHub App installation token later would allow those CI runs to begin without manual approval while preserving the same Release pull request flow.
