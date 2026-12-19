# Expo apps: fix what lay gets wrong, follow API helpers, add an `expo` pack

Status: written 2026-12-19, checked by one reviewer reading it as the builder, not yet approved. Nothing here is built.

## Why

lay should show a phone app and its back end on one map: which screen calls which route, what else joins the
two (push, links into the app, web pages the app opens), and how the app is configured. The usual pairing is
an Expo app and a Laravel JSON API, with the `php` library pack reading the back end.

Today the built-in `expo-router` pack already gives screens, layouts, `+api` routes, navigation and broken-route
errors, and a `fetch` written out in full links to the Laravel route it names. Tests on made-up apps found:

- wrong facts from the built-in packs;
- calls through an app's own helper (`api.widgets()` → `request('/widgets')` → `fetch`) link to nothing;
- nothing for the app's configuration, push, links into the app or web pages it opens.

## Goals

1. No wrong fact from the cases below.
2. A screen that calls an app's API helper shows a link to the route it reaches.
3. An importable `expo` library pack adds the Expo-only facts.

## Non-goals (this version)

- Screens of apps built with React Navigation without Expo Router.
- GraphQL, tRPC, realtime sockets, Firebase, file-upload helpers, on-device databases, `openapi-fetch`.
- A base address set at run time (a changed `let`, a request interceptor).
- `+native-intent` rewrites, and checking that platform-only screens have a shared file.
- A Laravel `Notification` sent through a custom Expo channel.
- Linking across two lay projects: app and back end must be under the one folder lay scans.
- Any new warning from the `expo` pack.

## Anti-goals

- A link or warning that is wrong. Leaving something out is better.
- Running the app's configuration code.
- Losing a link lay draws today, unless a more exact one replaces it. One exception, under "Base address".

## Constraints

- No new npm dependencies. A library pack is one `.mjs`, Node built-ins only, at most 2 MiB.
- App configuration is read, never run. `.env` values are never read.
- Node 22.12 and later.
- Public repository: fixtures and examples use made-up names only.

## Approaches

| | What | Trade-off | Picked |
| --- | --- | --- | --- |
| A | Everything in lay | Nothing to import or share | |
| B | Only an importable pack | An imported pack cannot remove or replace what a built-in emits, so the wrong facts stay and the map contradicts itself | |
| C | Fixes and helper-following in lay, Expo-only facts in an importable pack | The pack is the smaller part | **Yes**, by the owner on 2026-12-19: packs people can import are the aim |

## Design

Built in this order. Each step is usable alone and has its failing test first.

A **phone app** is a package that lists `expo` or `react-native` in its dependencies or dev dependencies (a peer
dependency does not count) and does not list `next`. This is read from the package's `dependencies` and
`devDependencies` fields, not from `hasDependency`, which counts peers. The same test decides where the `expo`
pack applies.

### 1. Read the app's configuration (in lay, shared)

A new `src/system/runtime/expo-config.ts` gives the values written in `app.json`, `app.config.json` and
`app.config.ts|js` (also `.mts .cts .mjs .cjs`), following Expo's order (the code file wins and may spread the
static one; a top `expo` key replaces the root). It also reads the `env` values of `eas.json` build profiles.
It uses the parser only. A value is one of three kinds:

- **written**: the literal;
- **from the environment**: `process.env.NAME`, with its `??` or `||` default when one is written;
- **unknown**: built by a call or an unknown spread. Not guessed.

It imports TypeScript as a type only, so a library pack can bundle it. Read: `name`, `slug`, `scheme`,
`ios.bundleIdentifier`, `android.package`, `ios.associatedDomains`, `android.intentFilters`, `extra`, and the
`expo-router` plugin options (`root`, `redirects`, `rewrites`).

### 2. Fix the wrong facts (in lay)

| Now | After |
| --- | --- |
| `` `/widgets/${id ?? ''}` `` is read as `/widgets/`: a false error, or a link to the list | The empty value is dropped when it would leave a whole path segment empty, here and in `cond ? id : ''`. It is kept elsewhere (`` `/orders${query ?? ''}` ``). Applies to navigation and to requests |
| `redirects`, `rewrites`, router `root` and name in `app.config.ts` are ignored: false errors, false or missing screens | Read through step 1. A redirect with a written destination gives the link to it |
| Redirects that lay cannot read (computed) still give unknown-route errors | No unknown-route errors for that app, and one log line says why |
| `ping+api.web.ts` appears as an endpoint | Not emitted: Expo does not accept it |
| A relative `fetch('/api/…')` in a phone app links to another folder's back end | It reaches only the app's own `+api` routes. See "Relative paths" |
| `` `/orders${query}` `` links to `/{page}` although `/orders` exists | The written route wins |
| `$EXPO_PUBLIC_…` names are "undeclared" when EAS stores them | No warning for `EXPO_PUBLIC_` names when an `eas.json` build profile of that app names an `environment` |
| `` `${API_URL}/widgets` `` links to the web page `/widgets` when the API route is `/api/widgets` | See "Base address" |

**Base address.** In `` `${base}/widgets` ``, `base` is an env variable or an `extra` key.

- A written value of it (the `??` default, the `extra` value, an `eas.json` profile value) supplies its path:
  `https://host/api` makes the call `/api/widgets`. All written values must agree on the path; when they
  disagree, the base counts as not written.
- No written value, in a phone app: lay tries `/widgets` and `/api/widgets`, and links only when exactly one
  exists, marked inferred. When both exist, no link. This can remove a link drawn today, on purpose: lay cannot
  tell which of the two is meant.
- No written value, elsewhere: as today.

**Relative paths.** The new rule covers `fetch`, and `axios` or `ky` instances whose base is not set later (no
interceptor and no `.defaults.baseURL` assignment in the file that builds them). Others keep today's inferred
link. The package judged is the one where the link starts. Web front ends keep today's behaviour.

**A new option**, off by default: `packOptions.http.apiEnv: ["EXPO_PUBLIC_API_URL"]`. It limits only the guess
for a variable nothing declares: when set, only the listed names are matched against the project's routes, and
any other is another service. An `extra` key is listed as `extra.<key>`. Env bindings (compose) and routes that
declare the variable still win. lay cannot know this by itself, so without the option the link stays, marked
inferred.

### 3. Follow the app's API helpers (in the `http` pack)

Applies to all TypeScript and JavaScript, not only Expo.

- A **request function** is a function, arrow, object method or class method in the repo that makes a request,
  itself or through another request function.
- Its requests include those in callbacks it passes to a call (also inside an options object, such as
  `queryFn`) or runs at once. Functions it returns or stores are request functions of their own.
- lay reports the request where the function is **called**, with the arguments put in. So the link starts at the
  screen, also through `screen → api.widgets() → request(path) → fetch`.
- Calls it can resolve: a name (local or imported, also through index files), `object.method`, `this.method`, and
  `instance.method` for `new SomeClass()` in the repo. A function given by name as `queryFn` or `mutationFn`
  counts as a call without arguments.
- Imports are resolved for relative paths, `@/ ~/ src/` (today), and also tsconfig `paths` and workspace
  package names (`name`, `exports`, `main`), so a shared API package in a monorepo is followed.
- At most 4 functions between the call and the request. Recursion stops.
- The report inside a function is dropped only when **every** use of it outside tests is a resolved call (or a
  `queryFn`/`mutationFn` name) and it is not a framework entry point (a route file's default export, a route
  handler, a platform function). A recursive call does not count as a use. Otherwise it is reported inside as
  today, and resolved callers get their links too. When lay is unsure, the report stays inside.
- Where a function's whole URL path comes from a parameter (`request(path)`), a second request that uses no
  parameter (token refresh, logging) stays inside and is not passed to callers, also when it goes through another
  helper. All other functions pass every request up.
- A piece still unknown after substitution never matches a route on its own.
- A base from `Constants.expoConfig.extra.<key>` is read through step 1 and follows "Base address".
- Followed links are inferred and carry `through` (the function names). Following raises no new warnings.

### 4. The `expo` library pack

`library-src/expo/` builds `library/expo.mjs`; it is added and allowed like `php`. It runs after `expo-router`,
applies only where a package depends on `expo`, needs `parsers`, and only adds.

| Fact | Read from | On the map |
| --- | --- | --- |
| App settings | step 1 | name, scheme, bundle id, package, link domains on the app |
| Build profiles | `eas.json` | channel, environment and the hosts of `EXPO_PUBLIC_…_URL` values per profile. No other values |
| Push | `getExpoPushTokenAsync` | app `uses` Expo Push: the same node the back end calls |
| Web pages and sign-in | `openBrowserAsync`, `openAuthSessionAsync`, `Linking.openURL`, `WebView` `source.uri` | `http` link from the screen to the web route, or to the host. Through an env base only when the variable is bound or listed in `packOptions.expo.apiEnv` |
| Third-party sign-in | written `issuer` of `expo-auth-session` | `uses` link to that host |
| Links into the app | PHP and JS strings `scheme://path`, also a `config()`/`env()` default plus `'://path'` | link from the back end to the screen with that path, else to the app. Inferred |
| Universal and app links | `apple-app-site-association`, `assetlinks.json` that name this app's bundle id or package | `navigates` link from the back end to the app, with the paths |

The `php` pack also learns the Composer Expo push packages as the same "Expo Push" service.

### 5. Docs

`docs/PACKS.md` (the library table and both `apiEnv` options), the wiki page, `README.md`, `CHANGELOG.md`. The
desktop Library list picks the pack up by itself.

## Left to the builder

Internal function shapes, attribute names, how results are cached, and how the built-in `http` evaluator is
bundled into the pack.

## Done means

- Every row of the step 2 table, the base-address and relative-path rules, and every helper shape in step 3 have
  a test that failed first.
- A made-up app and API show screen → route links through two layers of helpers.
- `library/expo.mjs` is what its sources build and passes the import check.
- All existing tests pass.
- A before and after scan of the web project that was used to check the `php` pack: no link is lost except where
  a link from the caller replaces it, or the base-address rule drops it. The differences are reviewed with the
  owner. Nothing from that project goes into the repository.

## Calls made while writing this

The owner did not decide these; change any of them.

1. Without a written base, a phone app's `/widgets` may match `/api/widgets`.
2. `tsconfig` paths and workspace packages are followed too.
3. The before and after scan uses the project the `php` pack was checked on.
4. `apiEnv` limits only the guess, never a binding the project states.

## Known limits

- Deep links and universal links rest on what the two sides write; they are marked inferred.
- A web export of the app served by the back end would make relative calls real; lay does not link them.
- Until a real Expo Router app is scanned, the helper shapes are the ones common in made-up apps.
