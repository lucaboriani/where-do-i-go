# MANDATORY RULES

1. **BE CONCISE UNLESS OTHERWISE STATED.**
2. **SIMPLICITY BEATS CLEVERNESS.**

They outrank everything below. A shorter answer and a plainer implementation are the defaults;
length and cleverness have to be asked for. When a rule further down this file could be read two
ways, these two decide it.

---

@AGENTS.md

# CLAUDE.md

Rules and invariants for this repository. Read every session. Dense on purpose.

## This file, AGENTS.md, and the Next.js managed block

`next dev` on Next 16.3+ writes a managed block of Next.js agent rules, delimited by HTML
comment markers spelled `BEGIN:nextjs-agent-rules` and `END:nextjs-agent-rules`.

**Those markers are deliberately written here without their `<!--` and `-->` wrappers, and that
is load-bearing — do not "fix" it.** Until 2026-09-05 this section quoted them in full, which
made *this file* contain a well-formed managed block inside a backtick-quoted paragraph. The
consequences were the opposite of what the section claimed:

- `hasCurrentAgentRules()` scans `AGENTS.md` **and** `CLAUDE.md`. It found the block here, saw
  it matched Next's current text exactly, and returned early — so `writeAgentFiles()` never ran
  and `AGENTS.md` was never given the block at all. `TODO.md` blamed this on "only `next build`
  has run", which was wrong: `next dev` had run many times through the e2e harness.
- Worse, it was latent rather than merely untidy. On a Next upgrade the block text changes, the
  early return stops firing, and `writeAgentFiles` evaluates
  `agentsMdExists && (agentsMdHostsBlock || !claudeMdHostsBlock)` → `true && (false || false)`
  → false, falls through to `if (claudeMdExists)`, and **upserts into `CLAUDE.md`** — rewriting
  the middle of this very paragraph. The rule would have failed exactly when it mattered.

Note that `claudeMdHostsBlock` tests for the START marker **on its own**, so breaking the pair
is not enough: the literal `<!` `-- BEGIN:…` string must not appear in this file in any form.

It never truncates existing content — it replaces the block in place if the markers are present,
otherwise appends it to the end of the file. Which file receives it, per
`node_modules/next/dist/server/lib/generate-agent-files.js`:

- If `AGENTS.md` exists, the block goes there and `CLAUDE.md` is left alone.
- If only `CLAUDE.md` exists, the block is appended to *this file*.
- If neither exists, it creates `AGENTS.md` with the block and `CLAUDE.md` containing
  `@AGENTS.md`.

**This repository keeps an `AGENTS.md`, so the managed block lives there and never touches this
file** — true as of 2026-09-05, and verified by running `next dev` and watching `AGENTS.md`
receive it, rather than by reading the code alone. `CLAUDE.md` imports it via `@AGENTS.md` at
the top, so the Next.js rules are still in context. Do not delete `AGENTS.md`, or the block
starts landing here.

Commit the managed block when it changes. Stripping it from a diff only recreates it as an
uncommitted change on the next `next dev`.

Never set `agentRules: false`. Next's own benchmarks show agents do better with the bundled
docs in context.

## Everything else here is authoritative

**Keep this file rules, not reasoning.** It is read every session, so every line is paid for on
every task. A rule belongs here; the measurement, the trap and the argument behind it belong in a
file under `docs/` that this one points at. A section past roughly forty lines is the signal to
split it rather than keep appending — and the reasoning is moved, never deleted.

If `/init` or any other tool generates project rules, **merge into this file, never replace
it.** These rules encode design intent that cannot be inferred by reading the code, and during
early phases the code is incomplete — a scan-generated description would document a half-built
app as if it were the design.

Existing sections stay as written. Append genuinely new findings to the relevant section. If a
generated line contradicts a rule here, the rule wins, and the contradiction means the code
has drifted from the design.

## Next.js: read the bundled docs, not your training data

Next 16 has breaking changes against most training data. Version-matched documentation ships
inside the package at `node_modules/next/dist/docs/`, mirroring the structure of the docs
site. **Read the relevant guide there before writing Next.js code.** No network request
needed, and it upgrades with the package.

Markdown over the network also works if needed: append `.md` to any `nextjs.org/docs` URL, and
the per-error pages under `/docs/messages` are written for agents to read but are not bundled.

Two runtime tools matter here, because this app is map- and browser-heavy and its most
confusing failures are invisible in server logs:

- **`logging.browserToTerminal`** forwards browser console errors and warnings to the terminal.
  Keep it on. MapLibre and Solid-OIDC failures happen in the browser.
- **The Next.js MCP server** at `/_next/mcp` on the running dev server exposes routes, server
  logs, and compilation issues. `get_compilation_issues` and `compile_route` answer "does this
  compile" without a full `next build`.

`next dev` writes its PID, port and URL to `.next/dev/lock`. Connect to the running server
rather than starting a second one.

For build failures where the error alone is not enough, `next build --debug-prerender` turns on
server source maps and continues past the first failure.

## How work is done here — mandatory

**Test-driven, and delegated to subagents. Both, always.** This is not a style preference; it
is how this repository is worked on, and it applies to features, bugfixes and refactors alike.

### 1. Test first

1. `test-specialist` writes a **failing** test and shows the failure. A test that passes the
   first time it runs is suspect: either the behaviour already existed, or the test asserts
   nothing.
2. Only then does implementation start — `nextjs-specialist` for anything rendered,
   `solid-specialist` for anything touching the Pod.
3. `test-specialist` re-runs and confirms the test now passes for the right reason.
4. `fullstack-solid-reviewer` reviews the diff before it is considered done. It is read-only,
   so it cannot quietly fix what it finds — which is the point.

Do not write implementation code before its test exists. If a test genuinely cannot be written
before the implementation, say so and explain why rather than skipping the step silently.

### 2. Use the subagents

The four definitions live in `.claude/agents/`. They exist because each carries context that is
expensive to reconstruct — the phase-0 findings, the import boundary, the datatype rules, the
ways tests in this project have passed while verifying nothing. Working around them wastes that.

| Agent | For |
|---|---|
| `test-specialist` | every test, and the failing test that opens the loop |
| `nextjs-specialist` | App Router, React, Tailwind, shadcn, MapLibre |
| `solid-specialist` | Pod reads and writes, RDF, ACLs, vocabulary |
| `fullstack-solid-reviewer` | reviewing the diff — read-only, by design |

### 3. Definition of done

Work is **not done** until all of these pass. Run them, read the output, and only then say so.
**Check `node -v` prints v22.x first** — see the Node version note under Commands; these all run
and pass on an unsupported runtime, so a green result on the wrong Node proves less than it looks.

```
npm run pod:dev &           # FIRST — see below. Without it, `npm test` skips the integration tests
npm test                  # vitest — unit, integration, guardrails
npm run lint              # eslint, including the project guardrails
npm run typecheck         # tsc --noEmit
npm run validate:fixtures # the normative Turtle in docs/data-model.md
npm run check:vocab       # lib/vocab.ts vs the data model, both directions
npm run check:commands    # this file's commands vs package.json
npm run check:structure   # layout, comment length, notes.md pointers; reports drift
npm run build             # reads the Pod; needs one running
npm run size:public       # what a public page actually ships
npm run format:check      # prettier, production code only
```

**Start the Pod before `npm test`, not just before `npm run build`.** The Community Solid Server
integration tests skip themselves when nothing answers on `localhost:3001` — correctly, as
skips rather than vacuous passes. But `npm test` then reports green having never run
`test/integration/pod-read.integration.test.ts`,
`test/integration/pod-access.integration.test.ts`,
`test/integration/pod-authoring.integration.test.ts`, or
`test/integration/pod-delete.integration.test.ts` at all, and the list
above put the Pod requirement only against `build`, six lines too late. With a Pod up they pass
in a few seconds. They are real tests, not rot — which is precisely why a run that quietly omits
them is the "half a check" this section warns about.

**The file names are the durable form of that, and a count is not.** This paragraph said "23
of them" from 2026-09-04 until 2026-09-06, when two of the files ran 29 — the number moves
every time any file gains a case, and it was never the point. `pod-authoring.integration.test.ts`
joined the set on 2026-09-16 (the studio authoring/publishing ACL proof), and
`pod-delete.integration.test.ts` on 2026-12-01 (deleting leaves nothing, `.acl` included, behind).
If another integration file appears, name it here; do not reintroduce a total.

**An eleventh command, path-scoped rather than unconditional.** If the diff touches any of

```
lib/studio/**   app/(studio)/**   components/studio/**   app/(public)/client-id.jsonld/**
lib/media/**   lib/pod/write.ts   lib/pod/delete.ts   hooks/studio/**
components/public/**   lib/map/**   hooks/map/**   hooks/trip/**
app/(public)/page.tsx   scripts/seed-dev-pod.ts
```

then `npm run test:e2e` must pass too, as
`env -u CLAUDECODE -u AI_AGENT E2E_PORT=3007 npm run test:e2e`.

**Three seams, not one: auth, media, and the public map.** Why each of those paths is listed, why
the gate is scoped to the diff instead of joining the list above, why it over-fires on test-only
diffs deliberately, and the control that proves the integration suites ran rather than skipped —
all in **`docs/testing-gates.md`**. Read it before narrowing a glob or skipping the run.

"It should pass" is not done. **Never report work as complete on the strength of a command you
did not run, or a result you did not read.** If something fails, say which and why — a failure
reported plainly is worth more than a green summary that is wrong.

Two failure modes this project has already hit, so check for them specifically:

- **A green run that verified nothing.** A skipped integration test reporting as passed; a
  negative test whose fixture edit silently failed to apply; a lint rule exercised at a path it
  does not cover.
- **Half a check.** An HTTP status asserted without its body — that shipped a zero-byte 404.

## What this is

A travel diary. A public, server-rendered Next.js site reads trips and entries from the
owner's Solid Pod; a client-side studio lets the owner write to it. There is no database and
no server-side session anywhere in the system.

## Read before writing code

| File | What it is |
|---|---|
| `docs/data-model.md` | **Normative.** The RDF contract. Never invent a predicate. |
| `docs/versions.md` | Resolved dependency versions and known agent traps. |
| `docs/decisions.md` | Why the stack is what it is. Do not re-litigate. |
| `docs/design-brief.md` | Visual direction, fixed vs open decisions. |
| `docs/phase-0-spike.md` | Platform assumptions still unverified. |
| `TODO.md` | Ordered task list, including installation and setup. Start here. |
| `docs/code-structure.md` | Why the size and comment rules are what they are, with the measurements |
| `docs/testing-gates.md` | Why the e2e gate lists the paths it does, and how to prove a run was not empty |
| `AGENTS.md` | Pointer file; hosts the Next.js managed block. Do not delete. |

## Blocked until decided

**Resolved 2026-09-16.** The `dy:` namespace URL is `https://zeropara.me/ns/traveldiary#`,
the maintainer's chosen domain. It is a permanent identifier baked into every triple. The
example.org placeholder blocker that used to prevent writes to a live Pod is cleared.

## Architecture invariants

1. **The Pod is the only datastore.** No database, no ORM, no Prisma, no Supabase, no KV. If a
   task appears to need a database, it needs an index resource — see `docs/data-model.md` §7.4.
2. **The Pod cannot be queried.** No server-side filtering, sorting, or aggregation exists.
   Reads go through the index resource. There is no SPARQL endpoint.
3. **Two access paths, one app.** The public path uses unauthenticated `fetch` from the
   server. The studio holds the visitor's own Solid session in their browser. These never mix.
4. **Never hold Pod credentials server-side.** No server session, no service account, no
   proxying writes through a route handler. Writes go browser → Pod directly.
5. **The studio route guard is UX, not security.** All authorisation is enforced by the Pod.
   Never write code that treats the owner check as a guarantee.
6. **Zero required API keys.** Any dependency needing a signup is rejected. This is a product
   feature, not a preference. Tile URL and Pod root are env vars with working defaults.
7. **Host-neutral.** No `@vercel/*`, no Netlify-specific packages in application code.
   Standard Next APIs only. Netlify is the deploy target; self-hosting must stay possible.

## Hard rules

**Data layer**

- All IRIs come from `lib/vocab.ts`. No predicate string literals anywhere else. Enforced by
  `no-restricted-syntax`.
- No blank nodes. Fragments only (`#it`, `#place`, `#geo`, `#photo-1`).
- Validate on read. Every read returns a typed object or a structured error via Zod. Never
  index into raw triples in a component.
- Check `dy:schemaVersion` on every top-level read.
- Explicit datatypes: `xsd:date`, `xsd:dateTime` **with UTC offset**, `xsd:decimal` for
  coordinates (never float), `xsd:integer` for counts.
- Language-tag all human-readable literals.
- Every write carries a precondition: `If-None-Match: *` to create, `If-Match: <etag>` to
  update. A blind PUT is a bug.
- Deletes follow docs/data-model.md §10 "Deleting": `If-Match` on every document; only containers are deleted unconditionally (a non-empty one refuses with 409).
- Access control only through `lib/pod/access.ts`. Enforced by `no-restricted-imports`.

**Public / studio boundary**

- Separate root layouts: `app/(public)/layout.tsx` and `app/(studio)/layout.tsx`. No shared
  provider tree.
- `(public)` must never import from `(studio)`, and must never import the Solid auth library,
  Radix, Zod schemas used only for writes, or image-processing code.
- A bundle-size budget on public routes fails CI. This is the real enforcement.
- Studio pages are thin server components, but the `dynamic(…, { ssr: false })` import of the
  client shell lives **inside a `"use client"` wrapper, not in the page**. Next 16 rejects the
  shorter spelling outright: "`ssr: false` is not allowed with `next/dynamic` in Server
  Components. Please move it into a Client Component" — see
  `node_modules/next/dist/docs/01-app/02-guides/lazy-loading.md`, confirmed by building a probe
  page. So the shape is **server page → `"use client"` wrapper → `dynamic(…, { ssr: false })`**,
  three files rather than two. The page stays a server component because that is what may read
  `OWNER_WEBID`, `SITE_URL` and `SITE_NAME`: none of them are `NEXT_PUBLIC_`, so `lib/config.ts`
  throws in the browser and the shell has to receive them as props.
- `lib/pod/read.ts` is unauthenticated and shared. `lib/pod/write.ts` and
  `lib/pod/access.ts` are studio-only.

**Media**

- Resize client-side before upload, in a Web Worker: thumb, web (~1600px), and a tiny blur
  placeholder. Store all three plus dimensions.
- Strip EXIF from every uploaded derivative. Originals either are not uploaded or are
  stripped too — never uploaded with GPS intact.
- Coordinates are fuzzed **before** the write. The Pod never stores a coordinate more precise
  than what is published.

**Map**

- One MapLibre instance, mounted once, never remounted across navigation or drawer state.
- Lazy-mount on intersection.
- `setProjection` only inside the `style.load` handler.
- Never remove the OpenStreetMap attribution control.

**Styling**

- Tailwind v4, CSS-first. Design tokens in the global stylesheet under `@theme`.
- Arbitrary Tailwind values are banned outside `components/ui/**` (shadcn's copied source is
  exempt).
- Fixed dark theme. Palette lives at `:root`, not under a `.dark` class. No theme toggle.

## Code structure

**Reasoning, measurements and traps: `docs/code-structure.md`.** This section is the rules. Read
that file before arguing with one.

Numbers are **tendencies, then hard bounds**. Both exclude comment-only and blank lines.

| Rule | Tendency | Hard bound | Applies to |
|---|---|---|---|
| Render function | 130 | 200 | `components/**`, `app/**`, `hooks/**` |
| Util / lib function | 50 | 80 | `lib/**`, `scripts/**` |
| Inline comment block | 3 lines | 6 lines | **production code**, except `components/ui/**` |
| Test file | 600 | 1000 | `**/*.test.{ts,tsx}` |
| Test function body | no limit | no limit | — |

- **ESLint errors at the hard bound; `check:structure` reports the tendency and fails on none of
  it.** That is "tend to, not a dictate" made mechanical. **Do not tighten the lint rules to the
  tendency values.**
- **`npm run lint` carries `--max-warnings 0`**, so a stale `eslint-disable` fails the build
  rather than warning. That is how an exemption leaves when its function shrinks.
- **The comment bound binds production code; test docblocks are exempt but still ratcheted.**
  Production reached zero on 2026-09-09 and is now a hard bound — a single block over six lines
  fails the build. The test half is frozen at its measured count and fails if it rises, so
  "exempt" means *not rewritten*, never *unbounded*.
- **Comments say what the code cannot, in three lines or fewer.** Anything longer moves to a
  sibling `notes.md`, and the code keeps `// <one line>; see ./notes.md#anchor`. An anchor that
  does not resolve fails `check:structure`. Notes cite `docs/data-model.md` by section rather
  than restating it. One exception: a trap warning at the point of danger stays inline, as one
  shouted line plus a pointer.
- **One component, one folder** — named file, one-line `index.ts` barrel, its test, its
  `notes.md`. The rule binds `.tsx`; a flat `state/` module beside it is fine. A barrel
  re-exports one component, never a directory of them. `components/ui/**` stays flat.
- **Every React hook lives in `hooks/<area>/`** — a root directory beside `components/`, never
  inside a component folder. `hooks/studio/**` is fenced from the public path exactly as
  `lib/studio` is, bare directory and subpath both; `hooks/map/**` is publicly reachable and
  belongs in the belt. `vitest.config.ts`, `check:structure`'s `DIRS` and the length bound are
  already wildcarded at `hooks/**` and need nothing for a new area. The two that are hand-typed
  do, and a studio-shaped area on the auth or media seam makes three: the boundary block's
  pattern group, the belt block's `files` array for a publicly reachable area, and the
  path-scoped `test:e2e` list above — **all in the same commit**, because an area in none of
  them is fenced by nothing and no check says so until something public imports it. The e2e
  list is the one with no test behind it at all. See `docs/code-structure.md`.
- **`lib/` holds no React.** Pure and reusable goes to `lib/studio/<topic>/`; hooks go to
  `hooks/<area>/`; presentation stays in the component folder.
- **Tests live beside their subject** — same directory, base name matching the part before the
  first dot. Three kinds have no subject and stay in `test/`: the shared harness, the Pod
  integration suites in `test/integration/`, and the tests whose subject is the repository
  itself. `check:structure` carries that list and fails on a name in it that no longer exists.
- **An exemption is a comment with a reason and a removal condition**, never a bare disable:

```ts
/* eslint-disable-next-line max-lines-per-function --
   Stage B decomposes this; see docs/code-structure.md. Remove with the reducer. */
```

## Commands

**The Node version IS dictated. Select it before running anything.** `.nvmrc` pins `22.23.2`
and `package.json` declares `engines: ^22.22.2`. Not 24, and not 20 — the two Inrupt packages
disagree, and the 22 line is their only overlap, with `jsdom@30.0.1` setting the floor inside
it. Full reasoning in `docs/versions.md`.

```sh
nvm use            # reads .nvmrc
node -v            # must print v22.x — check, do not assume
```

A shell whose default `node` is something else is the normal case, not an exotic one: this has
already happened on the maintainer's machine, where the default is 20.20.0 with 22.23.2 sitting
installed alongside it.

`.npmrc` sets `engine-strict=true`, so **`npm install` and `npm ci` refuse** on a wrong runtime
rather than warning — verified on npm 10.8.2, which fails with "Unsupported engine" naming
required and actual. **`npm run` is not gated by it.** Also verified: a script ran happily on
v20.20.0 with the flag set. So every command below will still execute, and pass, on an
unsupported Node, and `node -v` remains a step you do rather than one the tooling does for you.

If `nvm` is not on `PATH` (a non-interactive shell, or an agent's shell that does not source the
profile), select the binary directly rather than giving up and using the default:

```sh
export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"
```

Node 20 does not obviously break anything today — the suite gives identical results on both, as
of 2026-09-03. That is exactly why this is worth writing down: nothing will tell you. But
`@inrupt/solid-client-authn-core@5.0.0` declares `^22.0.0 || ^24.0.0`, so from phase 2 onward —
the first code that actually loads the auth library — a Node 20 run is unverified rather than
merely untidy. **Reporting "the checks pass" from an unsupported runtime is a half-check**, in
the specific sense the definition of done above means it.

**The package manager is not dictated** — see `docs/decisions.md` §21. Run these with whichever
one the checkout uses: `pnpm <script>`, `npm run <script>`, `yarn <script>`, `bun run <script>`.
The script *names* are the contract; the runner is not.

```
dev                  # Next dev server
build                # production build
start                # serve the production build (`next start`); smoke-testing a build locally
test                 # vitest
test:e2e             # playwright: login redirect, media bytes, the WebGL map, studio phone layout
lint                 # eslint
typecheck            # tsc --noEmit
validate:fixtures    # tsx scripts/validate-fixtures.ts
check:vocab          # lib/vocab.ts vs docs/data-model.md, both directions
check:commands       # the commands above vs package.json
check:structure      # layout, comment length, notes.md pointers; reports length drift
format               # prettier --write, production code only (see .prettierignore)
format:check         # prettier --check, the same scope; in the definition of done
size:public          # gzip budget on what a public page ships; the only bundle budget, CI runs it
pod:dev              # local Community Solid Server
pod:seed             # seed it with the docs/data-model.md fixtures
```

`validate:fixtures` must pass. It parses every Turtle block in `docs/data-model.md`,
checks IRI resolution, and rejects blank nodes and wrong datatypes.

## Testing

- Unit tests against an in-memory fake Pod at the repository interface.
- HTTP-level tests with MSW.
- Integration tests against the local Community Solid Server.
- Playwright only for what cannot be meaningfully tested faster — never a slow duplicate of a
  fast test. Two flows clear that bar, as of 2026-09-06: the Solid login redirect, which cannot
  be unit-tested at all, and the media pipeline's uploaded bytes, which cannot be inspected
  anywhere else. jsdom has no `createImageBitmap`, no `OffscreenCanvas` and no encoder, and a
  jsdom `Blob` reaches MSW as the nine bytes of `"undefined"` — measured 2026-09-06. The rule
  has not been relaxed; the set of things that clear it grew by one, and the next addition has
  to earn it the same way, by measurement.
  **Amended 2026-11-18:** two more measured reasons clear it — WebGL (the map specs) and
  layout measurement (`studio-responsive.spec.ts`; jsdom reports every box as 0×0).
- Compare RDF by **graph isomorphism**, never bytes. Turtle has no canonical form; a
  byte-comparison test will be permanently red.

## Ask before doing

- Changing, adding, or renaming any `dy:` predicate or class.
- Changing the Pod container layout.
- Adding a dependency that requires an account, API key, or paid tier.
- Introducing any server-side session or credential store.
- Changing the access-control mechanism or its interface.
- Anything that puts a database in the stack.

## Current phase

**Phase 0** — the spike in `docs/phase-0-spike.md`. Answer its seven questions, record the
results, then delete the spike code. No feature work until it is done.

Then **phase 0.5**, the installation and setup checklist in `TODO.md`. It pins every version
and includes the theme tokens, the guardrail lint rules, and the local Pod command. Work
through it in order rather than scaffolding from memory — several steps exist specifically to
undo defaults that `create-next-app` and `shadcn init` get wrong for this project.
