# Crosslook

Crosslook computes how often a paired binary experiment would stop on a false positive under four monitoring rules, and replays ordered pairs in your browser.

[Open the local demo](http://127.0.0.1:4173/crosslook/) after running `npm start`. [Read the method locally](http://127.0.0.1:4173/crosslook/method.html) or see [GitHub Pages setup](#github-pages).

![Crosslook running its default audit. The cumulative probability of a false positive reaches 22.73% for repeated peeking and 3.52% for the final look only.](assets/crosslook.png)

At a nominal **5%** level, testing after every discordance through 100 discordances rejects **22.73%** of the time under the null. Testing at the final look alone rejects **3.52%** of the time. Crosslook counts first-crossing paths exactly under the null, then rounds probabilities for display. Alternative probabilities use binary64 weights.

Use Crosslook when two systems are scored on the same cases, or when a matched study records two binary outcomes per unit. It shows the cumulative risk of repeated testing, the power each rule attains at its attained false-positive rate, and the first rejection each policy would have recorded on the same observed sequence.

## Quick start

The demo is a static site with no remote assets or services. For local use, clone or unpack the repository and run the following from its root with **Node.js 22 or later**.

```sh
npm start
```

Open `http://127.0.0.1:4173/`. The default audit and constructed replay load on arrival. Change the horizon, look stride, target error rate, or alternative A-win rate. Select **Alternative** to explore power. Move **Inspect look** to see the cumulative probability through a particular look.

To run the default numerical example from the repository root:

```sh
npm run demo
```

All four rules use a nominal 5% target in this scenario. They attain different false-positive rates, so the power column compares the rules as configured.

| Policy | False-positive probability | Power at a 60% A-win rate |
|---|---:|---:|
| Final look only | 3.52% | 46.21% |
| Repeated peeking | 22.73% | 66.96% |
| Linear alpha spending | 4.92% | 42.88% |
| Anytime-valid e-process | 2.76% | 23.57% |

The default synthetic sequence starts with six A wins before balancing out to equal discordant wins at the horizon. Repeated peeking first rejects on discordance 6, corresponding to pair 8. The other rules never reject on this replay.

![The built-in replay shows repeated peeking rejecting at look 6, pair 8. The other rules have no observed rejection.](assets/replay.png)

## Work with your own pairs

Import a UTF-8 CSV with exactly two columns, `a,b`, in observation order. Use 1 for the target outcome and 0 otherwise.

```csv
a,b
1,0
1,1
0,1
0,0
```

A discordance is a pair where A and B differ. Concordances remain in the original pair count. A look happens after a scheduled number of **discordant** pairs, and the horizon is always a scheduled look. Replay shows the first crossing by policy, the original one-based pair index, and the ordinary p-value and e-value at observed looks. It uses the planned horizon even when the file ends early. The table shows rounded statistics beside exact, inclusive first-crossing cutoffs. Design choices made after seeing outcomes make the replay exploratory.

The browser reads CSV files in memory. **Download audit CSV** exports the design settings, inclusive A-win cutoffs, first-crossing probability, and cumulative probability under the null and alternative. Imported rows and filenames are absent from the export. Generate the same default audit in a terminal with `npm run --silent demo -- --csv > audit.csv`.

Run a custom design or replay from a terminal. Alpha and the alternative A-win probability are fractions.

```sh
npm run demo -- --horizon 100 --stride 5 --alpha 0.05 --alternative 0.6 --pairs pairs.csv
```

Run `npm run demo -- --help` for options. Add `--csv` and use `npm run --silent` to write only design rows.

## Rules and assumptions

- **Final only and repeated peeking.** Both use the two-sided conditional exact McNemar test. Repeated peeking applies the ordinary threshold at every scheduled look.
- **Linear alpha spending.** The engine selects symmetric boundaries while keeping the cumulative null probability at or below the proportion of the budget allocated through each look. The plan fixes both the horizon and the look schedule.
- **Anytime-valid e-process.** A uniform beta mixture of Bernoulli likelihood ratios starts at 1 and rejects at an e-value of at least `1 / alpha`. The comparison chart samples it on the same look schedule.

The null requires the A/B sign of each discordance to be fair conditional on the preceding history. The alternative uses independent signs with a constant A-win probability among discordances. This probability is distinct from the marginal success rate or absolute lift. The tool covers one matched endpoint with two-sided rules, a horizon of up to 1,000 discordances, and up to 100,000 input rows and 4 MiB per browser import. The browser accepts alpha values from 1% through 20%. Design inputs should be fixed before examining data. Independent-arm tests, clustered dependence, unblinded reordering, missing pair outcomes, and multiplicity across endpoints require other methods. [Calculation details](docs/method.html).

The null dynamic program uses arbitrary-precision counts and exact threshold comparisons. Alternative path weights and reported probabilities use binary64. Very small alternative probabilities may round to zero. The only bundled pairs are synthetic. The R fixture includes computed references and one published aggregate example with citation.

## Validation

`npm test` runs an exhaustive short-path check and tests boundaries, replay, CSV, and numerical results. The checked-in base R fixture uses `binom.test`, `pbinom`, `lbeta`, and an independently written survivor convolution for seven configurations. One test reproduces the two-sided exact p-value of 0.0703 (rounded) from Fagerland et al.'s worked example. [Primary paper](https://doi.org/10.1186/1471-2288-13-91).

GitHub Actions runs the test suite, default example, and release scan on Ubuntu for Node 22 and 24. A separate Chromium smoke job verifies the static app and CSV workflow at a Pages-style subpath. Running the app, numerical demo, and Node tests requires zero npm dependencies. R is optional and only needed to regenerate the fixture. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Related tools

| Tool | What it covers | Crosslook's scope |
|---|---|---|
| [gsDesign](https://keaven.github.io/gsDesign/reference/gsBinomialExact.html) | Exact binomial crossing for supplied boundaries and broader group-sequential design workflows | Preset two-sided rules, a chart, and matched-pair replay. General clinical designs and arbitrary boundaries are outside scope. |
| [sequential-analysis](https://pypi.org/project/sequential-analysis/) | Python e-processes, paired sequential sign tests, and a wider set of inference methods | A dependency-free browser comparison with exact first-hit probabilities and per-look export for this paired binary model. |
| [@elastic/statistics](https://www.npmjs.com/package/@elastic/statistics) | Fixed-look exact, mid-p, and asymptotic McNemar tests | Order-preserving replay and optional-stopping audits. Mid-p and asymptotic variants are outside scope. |

## GitHub Pages

The entire site lives under `docs/`, with relative asset links and no build step. In a published repository, select **Deploy from a branch** in **Settings → Pages** and choose **main** and **/docs**. The project URL will be `https://{{GITHUB_USER}}.github.io/crosslook/` if the repository is named `crosslook`. The Pages deployment serves the method at `method.html` under the same project path. [GitHub Pages publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## Citation and license

Cite **{{AUTHOR}} (2026). Crosslook (version 0.1.0) [Computer software].** See [CITATION.cff](CITATION.cff) for citation metadata. Distributed under the [MIT License](LICENSE).

## Development note

This project was developed with AI coding assistants under the author's direction; the author reviewed the code, tests and documentation.
