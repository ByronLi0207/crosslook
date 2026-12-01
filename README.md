# Crosslook

Crosslook computes how often a paired binary experiment would stop on a false positive under four monitoring rules, and replays ordered pairs in your browser.

[Run the demo](#quick-start) · [Use the sample CSV](#work-with-your-own-pairs) · [Deploy on GitHub Pages](#github-pages).

At a nominal **5%** level, testing after every discordance through **100 discordant pairs** rejects **22.73%** of the time under the null. Testing at the final look alone rejects **3.52%** of the time. Under the null, each discordance must be equally likely to favor A or B given the preceding history. Estimating how many total cases reach that horizon requires a model for concordances. Crosslook counts null first-crossing paths exactly and rounds reported probabilities.

![Crosslook running its default audit. The cumulative probability of a false positive reaches 22.73% for repeated peeking and 3.52% for the final look only.](assets/crosslook.png)

Use Crosslook when two systems are scored on the same cases, or when a matched study records two binary outcomes per unit. It compares cumulative false-positive risk and power, and shows where each policy first rejects on the same observed sequence.

## Quick start

The demo is a static site with no remote assets or services. For local use, clone or unpack the repository and run the following from its root with **Node.js 22 or later**.

```sh
npm start
```

Open the address printed by the server. Port 4173 is the default. If it is busy, run `PORT=0 npm start` to pick an available port, or set `PORT` to a specific port. The default audit and constructed replay load on arrival. Change the horizon, look stride, target error rate, or alternative A-win rate. Move **Inspect look** to compare cumulative null risk and alternative power through the same scheduled look. [Open the default local preview](http://127.0.0.1:4173/) · [Read the method in the local preview](http://127.0.0.1:4173/method.html).

To run the default numerical example from the repository root:

```sh
npm run demo
```

All four rules share a nominal 5% input. Repeated peeking applies it at every look. The rules attain different overall false-positive rates, so the power column compares the rules as configured.

| Policy | False-positive probability | Power at a 60% A-win rate |
|---|---:|---:|
| Final look only | 3.52% | 46.21% |
| Repeated peeking | 22.73% | 66.96% |
| Linear alpha spending | 4.92% | 42.88% |
| Anytime-valid e-process | 2.76% | 23.57% |

The default synthetic sequence starts with six A wins before balancing out to equal discordant wins at the horizon. Repeated peeking first rejects on discordance 6, corresponding to pair 8. The other rules never reject on this replay.

## Work with your own pairs

Import a UTF-8 CSV with exactly two columns, `a,b`, in observation order. For paired classifier evaluation, enter 1 when that system predicts the case correctly and 0 when it does not. Each row contains the two predictions scored on the same labeled case. [Bundled synthetic CSV](docs/example-pairs.csv).

| Known label | A predicts | B predicts | CSV row |
|---|---|---|---|
| Cat | Cat | Dog | `1,0` |
| Cat | Dog | Dog | `0,0` |

The second case records a concordance because both predictions are wrong. The CSV uses correctness indicators.

```csv
a,b
1,0
1,1
0,1
0,0
```

A discordance is a pair where A and B differ. Concordances remain in the original pair count. A look happens after a scheduled number of **discordant** pairs, and the horizon is always a scheduled look. The CLI summary gives A/B totals and the first rejection by policy. The browser also shows the ordinary fixed-look p-value and e-value at each observed look, with exact, inclusive cutoffs at first rejections. Both report the one-based data-pair index. The data-pair index counts outcome rows after the header and skips blank lines. CSV validation errors use physical file line numbers. Replay uses the planned horizon when the file ends early. Design choices made after seeing outcomes make the replay exploratory.

Replay the bundled four-row file from the repository root. Alpha and the alternative A-win probability are fractions.

```sh
npm run demo -- --horizon 2 --stride 1 --alpha 0.05 --alternative 0.6 --pairs docs/example-pairs.csv
```

At horizon 2 and stride 1, the two discordances reach both scheduled looks, including the final look. All four rules report no rejection.

Use the same file with a longer plan to see an incomplete replay.

```sh
npm run demo -- --horizon 6 --stride 5 --pairs docs/example-pairs.csv
```

The scheduled looks are at discordances 5 and 6. With two discordances in the file, the summary reports zero scheduled looks reached, the final-only rule reports `Final look not reached`, and the sequential rules report `No scheduled looks observed`.

Select **Load crossing example** in the browser to load the CSV with a horizon of 10 discordances, a stride of 2, and a 5% target. This shows how a concordant pair advances the data-pair index while the discordance count stays the same. [Crossing example CSV](docs/replay-pairs.csv).

```sh
npm run demo -- --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

The file contains 14 pairs, including two concordances. Repeated peeking first rejects at discordance 6, which comes from data pair 7. Monitoring ends at discordance 10 with six A wins and four B wins. The last two discordances raise the full-file A total to eight.

![The bundled crossing example shows the first repeated-peeking rejection at discordance 6, data pair 7, with six A wins within the plan and eight in the full file.](assets/replay.png)

Save the first CSV snippet as `pairs.csv` and pass `--pairs pairs.csv` to run a local copy. Choose the plan before viewing the data. Run `npm run demo -- --help` for options.

## Export an audit or a replay

**Download audit CSV** exports design results. The browser holds imported pair outcomes in memory. The CSV contains one row per policy and scheduled look. Generate the same default audit in a terminal with `npm run --silent demo -- --csv > audit.csv`.

| Columns | Meaning |
|---|---|
| `horizon`, `stride`, `discordances` | Counts of discordant pairs. `discordances` is the cumulative count at the scheduled look. |
| `alpha`, `alternative` | Fractions. For example, 5% is `0.05`. Alpha and the alternative are written as canonical plain decimals. Import those columns as text in a spreadsheet to retain precision. |
| `policy` | `fixed` is final look only, `naive` is repeated peeking, `spending` is linear alpha spending, and `anytime` is the e-process. |
| `lower_a_wins`, `upper_a_wins` | Inclusive A-win counts. A surviving path crosses at or below the lower cutoff or at or above the upper cutoff. Both cells are blank when that policy has no rejection boundary at the look. |
| `null_first`, `alt_first` | Fractions for a first rejection at this look, under the null and alternative respectively. |
| `null_cumulative`, `alt_cumulative` | Fractions for at least one rejection through this look, under the null and alternative respectively. |

**Download replay CSV** exports the applied settings, scheduled looks, inclusive cutoffs, and observed replay statistics. To export the crossing example from the CLI, run:

```sh
npm run --silent demo -- --replay-csv --horizon 10 --stride 2 --pairs docs/replay-pairs.csv > replay.csv
```

The replay CSV also has one row per policy and scheduled look. `look_reached` records whether the paired outcomes reached the look. `data_pair_index`, `a_wins`, `fixed_look_p_value`, and `e_value` describe reached looks. `first_crossing` is true only on a policy's first rejection. At unreached looks, the observed fields and `first_crossing` are blank. Cutoffs are present whenever the plan has a rejection boundary. Use one export flag per CLI invocation.

## Rules and assumptions

- **Final only and repeated peeking.** Both use the two-sided conditional exact McNemar test. Repeated peeking applies the ordinary threshold at every scheduled look.
- **Linear alpha spending.** The engine selects symmetric boundaries while keeping the cumulative null probability at or below the proportion of the budget allocated through each look. The plan fixes both the horizon and the look schedule.
- **Anytime-valid e-process.** A uniform beta mixture of Bernoulli likelihood ratios starts at 1 and rejects at an e-value of at least `1 / alpha`. The comparison chart samples it on the same look schedule.

The null requires the A/B sign of each discordance to be fair conditional on the preceding history. The alternative uses independent signs with a constant A-win probability among discordances. This probability is distinct from the marginal success rate or absolute lift. The tool covers one matched endpoint with two-sided rules, a horizon of up to 1,000 discordances, and up to 100,000 input rows and 4 MiB per browser import. The browser accepts alpha values from 1% through 20%. Design inputs should be fixed before examining data. Independent-arm tests, clustered dependence, unblinded reordering, missing pair outcomes, and multiplicity across endpoints require other methods. [Calculation details](docs/method.html).

The browser and CLI retain decimal alpha for exact cutoff comparisons. The null dynamic program uses arbitrary-precision integer path counts. The alternative rate is preserved in labels and CSV, and A-win and B-win weights are converted independently to binary64 from the decimal rate and its complement. The app and CLI flag when an interior input produces a weight that rounds to 1 or underflows to 0. Reported probabilities use binary64. The bundled pairs are synthetic. The R fixture includes computed references and one published aggregate example with citation.

### Planning under a total-case cap

Suppose each subject contributes two discordant rows and both rows always share a fair sign. The second row's sign is determined by the first. With two independent subjects, four recorded signs are unanimous with probability 50%, compared with 12.5% for four independent fair signs.

For a total-case cap, suppose independent cases are discordant 40% of the time and their discordance indicators are independent of the sequence of discordant signs. With a cap of 20 total cases, the chance of reaching a horizon of 10 discordances is 24.47%. For a final-only 5% test and a 60% A-win rate among discordances, power is 4.80% through 10 discordances and 1.18% by the total-case cap. For a multi-look choice, use the same 40% pilot discordance with a target paired lift of eight percentage points. This implies `q = 0.60`. Run the worked calculation from the repository root:

```sh
node scripts/plan-example.mjs
```

The example uses 100 planned discordances and a 250-case cap. Filter by attained false-positive risk through the horizon. Repeated peeking exceeds the 5% ceiling at 22.73%. Of the qualifying rules, final-only testing has the highest horizon power at 46.21% and always uses 100 discordances. Alpha spending has the highest power by the 250-case cap at 41.18%, compared with 24.21% for final-only testing. Under the alternative, alpha spending averages 83.01 discordances before rejection or the planned horizon. The calculation weights exported first-crossing probabilities by the chance of reaching each look. [Planning examples](docs/method.html#planning).

## Validation

Run the Node checks with Node.js 22 or later and Git on your path.

```sh
npm test
```

For the optional Chromium browser checks, install the development dependency and browser.

```sh
npm ci
npm exec -- playwright install --only-shell chromium
npm run test:browser
```

`npm test` runs an exhaustive short-path check and tests boundaries, replay, CSV, and numerical results. The checked-in base R fixture uses `binom.test`, `pbinom`, `lbeta`, and an independently written survivor convolution for seven configurations. One test reproduces the two-sided exact p-value of 0.0703 (rounded) from Fagerland et al.'s worked example. [Primary paper](https://doi.org/10.1186/1471-2288-13-91).

GitHub Actions runs the test suite, default example, and `npm run check:release -- --contributor` on Ubuntu for Node 22 and 24. The release scan checks for known credential formats and common home-relative paths. Separate Chromium, Firefox, and WebKit smoke jobs verify the static app and CSV workflow at a Pages-style subpath. Running the app, numerical demo, and Node tests requires zero npm dependencies. R is optional and only needed to regenerate the fixture. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Related tools

| Tool | What it covers | Crosslook's scope |
|---|---|---|
| [gsDesign](https://keaven.github.io/gsDesign/reference/gsBinomialExact.html) | Exact binomial crossing for supplied boundaries and broader group-sequential design workflows | Preset two-sided rules, a chart, and matched-pair replay. General clinical designs and arbitrary boundaries are outside scope. |
| [sequential-analysis](https://pypi.org/project/sequential-analysis/) | Python e-processes, paired sequential sign tests, and a wider set of inference methods | A dependency-free browser comparison with exact null path counts and cutoff comparisons, rounded probability outputs, and per-look export for this paired binary model. |
| [@elastic/statistics](https://www.npmjs.com/package/@elastic/statistics) | Fixed-look exact, mid-p, and asymptotic McNemar tests | Order-preserving replay and optional-stopping audits. Mid-p and asymptotic variants are outside scope. |

## GitHub Pages

The entire site lives under `docs/`, with relative asset links and no build step. In a published repository, select **Deploy from a branch** in **Settings → Pages** and choose **main** and **/docs**. The project URL will be `https://{{GITHUB_USER}}.github.io/crosslook/` if the repository is named `crosslook`. The Pages deployment serves the method at `method.html` under the same project path. On an authorized release, verify the deployed audit and method URLs before linking them from the opening section. [GitHub Pages publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## Citation and license

Cite **{{AUTHOR}} (2026). Crosslook (version 0.1.0) [Computer software].** See [CITATION.cff](CITATION.cff) for citation metadata. Distributed under the [MIT License](LICENSE). For an authorized public release, use the same approved attribution in this README, CITATION.cff, and LICENSE. An approved project-level credit can preserve contributor anonymity.

## Development note

This project was developed with AI coding assistants under the author's direction; the author reviewed the code, tests and documentation.
