# Development

You need Node.js 22.19+ and PostgreSQL 16+. The minimum Node.js version matches the `undici_v8` dependency used by service authentication.

```bash
npm install
npm run lint
npm run format:check
npm run check
npm run test:unit
npm run build
SMOKE_DATABASE_URL='postgresql://...' npm run smoke:views   # after build; required disposable DB
```

The committed project Lexicons in `lexicons/` and each `views/*/lexicon.json` define the public wire contract. The shared `org.hypercerts.view.*` and per-feed view Lexicons are published by the Release workflow, with no beta namespace; see [docs/RELEASING.md](RELEASING.md#publishing-orghypercertsview-lexicons). `lexicons.json` pins active external Lexicon dependencies by AT-URI and CID; it currently includes `com.atproto.repo.strongRef`. The previously installed `app.bsky.actor.profile.json` file is intentionally preserved but is no longer an active dependency or used for identity hydration. The generated TypeScript in `src/lexicons/` is ignored. Do not edit or commit it. The `codegen`, `check`, test, and build commands regenerate it; `npm run lint` also does so through its `prelint` hook before typed linting. Codegen stages only the standard `org.hypercerts.defs#uri`, `#smallBlob`, `#smallImage`, and `#largeImage` fragments from the pinned `@hypercerts-org/lexicon` package. This keeps the repository from committing duplicate definitions. `npm run lint:fix` applies ESLint autofixes, and `npm run format` formats maintained TypeScript, MJS, Markdown, YAML, project configuration, and project-owned view feed Lexicons. Generated and externally pinned Lexicons, the lockfile, and release changelogs are excluded. `AGENTS.md` explains a small, focused workaround in `scripts/fix-generated-defs.mjs` for the current `@atproto/lex` generator output that runs after codegen.

Check the committed network Lexicons against the manifest with:

```bash
npx --no-install lex install --ci --lexicons ./lexicons --manifest ./lexicons.json
```

Run `lex install --update` only when you mean to update those pinned dependencies.

Only view feed implementations remain: they own `views/<feed>/{config.ts,query.sql,lexicon.json}` and share the registry, request/params, SQL loader, grouping, and hydration code under `src/views/`. Each feed folder owns its feed id, description, grouping, accepted params and parser, shared/custom record-view configuration, and optional `hydrateRecords` batch; shared code has no feed-specific branches. Feed folders are kebab-case: the feed id equals the folder name, the feed Lexicon id is `org.hypercerts.view.<camelCase folder>`, and `paramsType` must reference a def in that feed's `lexicon.json`. Each `views/<feed>/config.ts` exports `createViewFeed(runtime, options)`. `npm run codegen` generates the ignored production registry `src/views/registered.ts` from the discovered feed folders in sorted order, so adding a feed does not require editing shared registry code. Supporting modules under `src/feed/` remain for the feed-scoped cursor codec (`cursor.ts`), stable public errors (`errors.ts`), and organization-quality constants and candidate collections (`types.ts`); `src/hydration/validation.ts` owns Certified profile validation used by actor views. During development, the watcher watches each `views/*/query.sql` along with the TypeScript source. The build copies each view feed SQL next to its compiled `dist/views/<feed>/config.js` before checking feed ids, params types, and that the production adapters load. The legacy feed SQL and query files and the legacy `lexicons/org/hypercerts/feed/` Lexicons were removed.

## PostgreSQL integration tests

Integration tests need a PostgreSQL 16+ database that you explicitly choose and that is empty and safe to discard:

```bash
TEST_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/views_service_test' \
  npm run test:integration
```

The test suite creates the smallest needed contract tables and test rows. It does not drop or empty existing tables. Never point it at a shared, staging, or production database.

To test against HappyView's migrated schema, use a separate disposable database with no application rows:

```bash
TEST_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/happyview_views_test' \
  npm run test:integration:happyview
```

This command needs `psql`. It checks the HappyView columns used by the service, then runs the behavior suite, which inserts synthetic view feed records and label rows. It does not apply HappyView migrations or prove that real records or labels have been ingested. Do not point it at a shared, staging, or production database. The suite has no supported label-import path; HappyView's label stream uses standard web PKI roots, so a self-signed local mock labeler cannot populate labels through the real subscription.

## Views sandbox smoke test

After `npm run build`, run the HTTP smoke script against a disposable PostgreSQL 16+ database:

```bash
SMOKE_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/happyview_views_test' \
  npm run smoke:views
```

`SMOKE_DATABASE_URL` is required. The script never falls back to `DATABASE_URL` because it creates tables and inserts synthetic rows, so it must never run against a live database implicitly. The script assumes `dist/src/server.js` is built, creates the minimal HappyView tables if absent, seeds synthetic records with a unique suffix, boots the built service on a local port, exercises `describeViews`, `getFeedSkeleton`, `getFeed`, both registered view feeds, grouped rows including the raw-row scan-budget fallback, typed record views including the shared `engagementView` counts, cursors, and error statuses, then stops the server process and deletes seeded rows, including rows inserted before a later seeding failure. CI runs this step after integration tests and the build against the same disposable PostgreSQL service. Never point it at a shared, staging, or production database.

## Releases

See [RELEASING.md](RELEASING.md) for when to add a Changeset and how releases are cut.
