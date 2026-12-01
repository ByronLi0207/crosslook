# Contributing

Crosslook uses native JavaScript modules in the browser and Node.js 22 or later.
There are no runtime npm dependencies. Serve the site with `npm start` and run
the checks with `npm test`, `npm run demo`, and
`npm run check:release -- --contributor`. CI uses this contributor-mode scan,
which accepts ordinary Git author, committer, and annotated tagger identities.

Use small changes with a deterministic example for changes to statistical
behavior. Keep probability and boundary calculations in `docs/engine.mjs`
so the browser and command-line example use the same implementation.
Explain new assumptions, the meaning of any new exported column, and how
you checked a new method.

The repository includes a base R reference fixture. Regenerate it from the
repository root with this command and inspect the diff alongside any changes.

```sh
Rscript --vanilla scripts/generate-reference.R
```

Use synthetic pairs in reproducers and examples. Reports work best when they
include the four design settings, a small input, the observed behavior, and
the expected behavior.

## Browser smoke check

Install the development tools and the Chromium headless shell to run the
Chromium checks from CI.

```sh
npm ci
npm exec -- playwright install --only-shell chromium
npm run test:browser
```

With Chrome already installed, set `CROSSLOOK_BROWSER_CHANNEL=chrome` when
running the smoke check. To run the Firefox and WebKit jobs locally:

```sh
npm exec -- playwright install firefox webkit
CROSSLOOK_BROWSER=firefox npm run test:browser
CROSSLOOK_BROWSER=webkit npm run test:browser
```

The script starts a temporary loopback server. On Linux, the CI jobs add
`--with-deps` to install the browser system dependencies in the runner.

## Release checks

Run `npm run check:release` in a checkout with the full history before preparing
the release. Release mode rejects shallow checkouts and checks the required
placeholder identities for authors, committers, and annotated taggers. Both
modes scan files, staged bytes, reachable historical blobs and paths, commit
messages, Git ref names, and annotated tag names and messages. Contributor mode
allows ordinary Git identities and scans the history available in its checkout.
The pattern checks cover absolute and common home-relative paths and known
credential formats, including Stripe, Google API, npm, and GitLab keys and tokens.
A release operator can supply
specific private names locally through the newline-separated
`CROSSLOOK_PRIVATE_TERMS` environment variable. The scanner checks PNG text
metadata, including compressed text up to a 1 MiB expansion limit per image.
Additions such as screenshots need a visual pass for visible non-English text,
private details, or machine paths. Compressed PNG pixel data is excluded from
text-pattern checks.

## GitHub Pages

The static site lives under `docs/` and uses relative asset links. In a published
GitHub repository, select **Deploy from a branch** in **Settings → Pages** and
choose **main** and **/docs**. For a repository named `crosslook`, the project
URL is `https://{{GITHUB_USER}}.github.io/crosslook/`, with `method.html` and the
`#crossing-example-button` fragment available under that project path. Verify
the deployed audit and method before linking to them from the README. Keep
approved attribution consistent across the README, CITATION.cff, and LICENSE.
[GitHub Pages publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
