# Crosslook

Crosslook computes how often a paired binary experiment would stop on a false positive under four monitoring rules, and replays ordered pairs in your browser.

[Run the browser demo](#quick-start) · [Paired-classifier walkthrough](#paired-classifier-walkthrough) · [Plan under a total-case cap](#planning-under-a-total-case-cap).

At a nominal **5%** level, testing after every discordance through **100 discordant pairs** rejects **22.73%** of the time under the null. Testing at the final look alone rejects **3.52%** of the time. Under the null, each discordance must be equally likely to favor A or B given the preceding history. Estimating how many total cases reach that horizon requires a model for concordances. Crosslook counts null first-crossing paths exactly and rounds reported probabilities.

![Crosslook's default audit flags repeated peeking above the 5% target at 22.73% false-positive risk through 100 discordant pairs. The final look reaches 3.52%. The table also shows A-favoring and B-favoring power.](assets/crosslook.png)

Use Crosslook when two systems are scored on the same cases, or when a matched study records two binary outcomes per unit. It compares cumulative false-positive risk and power, and shows where each policy first rejects on the same observed sequence.

## Quick start

The demo is a static site with no remote assets or services. For local use, clone or unpack the repository and run the following from its root with **Node.js 22 or later**.

```sh
npm start
```

Open the address printed by the server. Port 4173 is the default. If it is busy, run `PORT=0 npm start` to pick an available port, or set `PORT` to a specific port. The default audit and constructed replay load on arrival. Change the horizon, look stride, target error rate, or alternative A-win rate. Use **Inspect look** or enter a scheduled discordance count to compare cumulative null risk and power through that look. The table shows two-sided power and its A-favoring and B-favoring components. [Open the default local preview](http://127.0.0.1:4173/) · [Read the method in the local preview](http://127.0.0.1:4173/method.html).

## Paired-classifier walkthrough

Prespecify the case order, rejection rule and look schedule. The synthetic example uses 14 ordered cases and a 5% target, with a look every two discordances through a 10-discordance replay window. Score classifiers A and B on the same known label for each case. Use 1 for a correct prediction and 0 for an incorrect one. The table gives example predictions consistent with four rows of the bundled CSV.

| Data pair | Known label | A predicts | B predicts | CSV row |
|---:|---|---|---|---|
| 1 | Cat | Cat | Cat | `1,1` |
| 2 | Cat | Cat | Dog | `1,0` |
| 8 | Dog | Cat | Dog | `0,1` |
| 12 | Cat | Dog | Dog | `0,0` |

Keep concordant rows so the replay can map a first rejection back to the original case. In the browser, select **Load crossing example** to load both the plan and ordered scores. **Undo example replacement** restores the prior plan, replay and draft. [Open the local crossing example controls](http://127.0.0.1:4173/#crossing-example-button) · [Crossing example CSV](docs/replay-pairs.csv).

```sh
npm run demo -- --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

Repeated peeking first rejects in favor of A at discordance 6, data pair 7, with six A wins. A monitor following that rule would stop there. The other three rules reach the end of the 10-discordance window without rejecting. The remaining looks in the window are retrospective for repeated peeking. The window contains six A wins and four B wins. The full file contains eight A wins and four B wins.

![The crossing example highlights the repeated-peeking stop at discordance 6, data pair 7, in a replay window ending at discordance 10.](assets/replay.png)

## Planning under a total-case cap

For a total-case cap, suppose independent cases are discordant 40% of the time and their discordance indicators are independent of the sequence of discordant signs. With a cap of 20 total cases, the chance of reaching a horizon of 10 discordances is 24.47%. For a final-only 5% test and a 60% A-win rate among discordances, power is 4.80% through 10 discordances and 1.18% by the total-case cap. For a multi-look choice, use the same 40% pilot discordance with a target paired lift of eight percentage points. This implies `q = 0.60`. Run the worked calculation from the repository root.

```sh
node scripts/plan-example.mjs --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250
```

The example uses 100 planned discordances and a 250-case cap, with discordance indicators independent of the sequence of discordant signs. Filter by attained false-positive risk through the horizon. The eligibility check uses the exact null-path count and decimal ceiling before rounding. Repeated peeking exceeds the 5% ceiling at 22.73%. Final-only testing has the highest power through the horizon among the qualifying rules. Alpha spending has the highest power with the case cap. The case-cap calculation weights each first-crossing probability by the chance of reaching its look. [Planning examples](docs/method.html#planning).

| Qualifying rule | Null risk | Horizon power | Expected discordances without case cap | Power by 250 cases |
|---|---:|---:|---:|---:|
| Final look only | 3.52% | 46.21% | 100.00 | 24.21% |
| Alpha spending | 4.92% | 42.88% | 83.01 | 41.18% |
| Anytime-valid | 2.76% | 23.57% | 88.67 | 22.69% |

Use `--pilot-discordance` for the fraction of matched cases that are discordant, `--paired-lift` for the signed A-minus-B accuracy difference, and `--case-cap` for the total number of cases you can collect. Set `--horizon`, `--stride`, and `--alpha` before inspecting outcomes. With 35% pilot discordance and a seven-point lift, `q = 0.60`. The following schedule reaches 100 discordances by 320 cases with 92.95% probability. Alpha spending has 44.75% capped power, the highest among the rules within the 5% ceiling.

```sh
node scripts/plan-example.mjs --pilot-discordance 0.35 --paired-lift 0.07 \
  --case-cap 320 --horizon 100 --stride 5 --alpha 0.05
```

Run `node scripts/plan-example.mjs --help` for accepted ranges and defaults.

## Default numerical example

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

Import a UTF-8 CSV with exactly two columns, `a,b`, and one pair per row in observation order. The bundled four-row file includes all four outcomes. [Four-row example CSV](docs/example-pairs.csv).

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

Pass `--pairs` followed by a local filename to replay your own ordered cases. Run `npm run demo -- --help` for options.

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
| `alt_first_a`, `alt_first_b` | Fractions for a first rejection at this look in favor of A or B under the alternative, respectively. |
| `alt_cumulative_a`, `alt_cumulative_b` | Cumulative first-rejection fractions in favor of A or B under the alternative. |
| `null_endpoint`, `alt_endpoint`, `alt_endpoint_a`, `alt_endpoint_b` | `zero`, `interior`, or `one` for the cumulative null, alternative total, A-favoring, and B-favoring probabilities. |
| `fits_ceiling` | True when the cumulative null risk through this look is at most the exact configured alpha. |

Audit CSV probabilities are binary64 numbers. A CSV value of `0` or `1` can result from underflow or rounding. The browser and terminal distinguish such cases from exact impossibility or certainty, using `<0.01%` or `>99.99%` for interior probabilities near either endpoint.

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

The browser and CLI retain decimal alpha for exact cutoff comparisons. The null dynamic program uses arbitrary-precision integer path counts. The alternative rate is preserved in labels and CSV, and A-win and B-win weights are converted independently to binary64 from the decimal rate and its complement. The app and CLI flag when an interior input produces a weight that rounds to 1 or underflows to 0. Directional power partitions the first-crossing probability by which boundary is crossed. The bundled pairs are synthetic. The R fixture includes computed references and one published aggregate example with citation.

Suppose each subject contributes two discordant rows and both rows always share a fair sign. The second row's sign is determined by the first. With two independent subjects, four recorded signs are unanimous with probability 50%, compared with 12.5% for four independent fair signs.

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

GitHub Actions runs the test suite, default example, and `npm run check:release -- --contributor` on Ubuntu for Node 22 and 24. The release scan checks for known credential formats and common home-relative paths. Separate Chromium, Firefox, and WebKit smoke jobs verify the static app and CSV workflow at a Pages-style subpath. Running the app, numerical demo, and Node tests requires zero npm dependencies. R is optional for regenerating the fixture or running the external comparison below. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Related tools

| Tool | What it covers | Crosslook's scope |
|---|---|---|
| gsDesign 3.11.0 | [Binomial crossing with supplied boundaries](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsBinomialExact.Rd) and [group-sequential design](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsDesign.Rd) in R | Preset two-sided rules, a chart, and matched-pair replay. General clinical designs and arbitrary boundaries are outside scope. |
| sequential-analysis 0.1.0 | [Sequential sign tests with paired input and other sequential procedures](https://pypi.org/project/sequential-analysis/0.1.0/#methods) in Python | A dependency-free browser comparison with exact null path counts and cutoff comparisons, rounded probability outputs, and per-look export for this paired binary model. |
| @elastic/statistics 0.0.4 | [Fixed-look exact, mid-p, and asymptotic McNemar tests](https://unpkg.com/@elastic/statistics%400.0.4/README.md) | Order-preserving replay and optional-stopping audits. Mid-p and asymptotic variants are outside scope. |

The optional comparison uses gsDesign 3.11.0 and R 4.5.2. From the repository root, use the lockfile to restore the package versions into a local library and then run the check. This setup downloads R packages into the ignored `.gsdesign/` directory.

```sh
(
  mkdir -p .gsdesign/library .gsdesign/tmp
  export R_LIBS_USER="$PWD/.gsdesign/library"
  export RENV_PATHS_ROOT="$PWD/.gsdesign/cache"
  export TMPDIR="$PWD/.gsdesign/tmp"
  Rscript --vanilla -e '
    options(repos = c(CRAN = "https://cran.r-project.org"), Ncpus = 1L, timeout = 120)
    if (!requireNamespace("renv", quietly = TRUE)) install.packages("renv")
    renv::restore(project = ".gsdesign", lockfile = normalizePath("scripts/gsdesign.lock"),
                  library = Sys.getenv("R_LIBS_USER"), prompt = FALSE)
  ' &&
    Rscript --vanilla scripts/compare-gsdesign.R
)
```

The script checks the installed gsDesign version before it runs. It compares each rule's total and directional first-crossing probabilities against `gsBinomialExact()` using the same inclusive boundaries. It checks all five looks in the 10-discordance example and all 14 looks in a 97-discordance plan with stride 7 and a shorter final interval. [renv lockfile restore](https://pkgs.rstudio.com/renv/reference/restore.html).

## Citation and license

Cite **ByronLi0207 (2026). Crosslook (version 0.1.0) [Computer software].** See [CITATION.cff](CITATION.cff) for citation metadata. Distributed under the [MIT License](LICENSE).

## Development note

This project was developed with AI coding assistants under the author's direction; the author reviewed the code, tests and documentation.
