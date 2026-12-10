# crosslook

Crosslook helps you compare two systems tested on the same cases. It shows how checking results early changes the chance of a false positive, and when each rule would have stopped on a recorded sequence.

[Open the calculator](https://byronli0207.github.io/crosslook/).

![The default design has a 22.73% false-positive risk when testing at each discordance through 100 discordances, and 3.52% with one final test.](assets/crosslook.png)

## Run the comparison

Use Node.js 22 or newer. There are no runtime dependencies, and `npx` fetches the command from GitHub.

```sh
npx github:ByronLi0207/crosslook
```

```text
Repeated peeking has a 22.73% false-positive risk. Testing once at the end has a 3.52% risk.
Target 5.00% across 100 scheduled looks through 100 discordant pairs.
                  False positive   Power at q=0.60
Final look only            3.52%           46.21%
Repeated peeking          22.73%           66.96%
Alpha spending             4.92%           42.88%
Anytime-valid              2.76%           23.57%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.
```

Compare the false-positive rates with the 5% target.
Checking at every look with the ordinary cutoff raises the risk to 22.73%.
The power column shows the chance of detecting a difference when A wins 60% of the disagreements.

For commands that use the bundled CSV files or the browser preview, clone the repository and run them from its root.

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
```

## More commands

| Task | Command | Guide |
| --- | --- | --- |
| Plan with a case budget | `npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Save the cutoffs for each look | `npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250 --csv > design.csv` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Replay cases with IDs | `npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs examples/inspection-cases.csv` | [Replay with case IDs](docs/guide.md#replay-with-case-ids) |
| Replay NOAA water levels | `npx github:ByronLi0207/crosslook --horizon 493 --stride 25 --pairs examples/battery-pairs.csv` | [The Battery case](docs/case-battery.md) |
| Save the observed looks | `npx github:ByronLi0207/crosslook --example --replay-csv > replay.csv` | [Export a replay](docs/guide.md#export-a-design-or-a-replay) |
| Save a paired replay report | `node scripts/vision-pairs.mjs examples/vision-burr-inspection.csv --threshold-um 80 --output pairs.csv && node scripts/demo.mjs --pairs pairs.csv --rule spending --horizon 15 --stride 5 --a-name v2.8 --b-name v2.7 --score-definition 'Correct call at 80 µm (reject at or above)' --report handoff.md` | [Archive a paired replay](docs/guide.md#archive-a-paired-replay) |
| Review vision errors by line and shift | `node scripts/vision-pairs.mjs examples/vision-mes-sample.csv --mapping examples/vision-mes-columns.json --threshold-um 80 --grouped --rule spending --horizon 15 --stride 5 --a-name 'Vision v3.4' --b-name 'Vision v3.3' --output quality.md` | [Review vision errors by line and shift](docs/guide.md#review-vision-errors-by-line-and-shift) |
| Open the browser preview | `npm start` | [Quick start](docs/guide.md#quick-start) |

Run the budget command without `--csv` to see the chance of reaching the horizon and power by the case cap.

## Input files

- Use UTF-8 CSV. Paired rows have `a,b` in that order, with one 0 or 1 score per system per case.
- Keep paired rows in observation order. If you add `case_id`, put it first or last and give each case a unique ID.
- [Unpaired rows](docs/guide.md#simulate-an-unpaired-ab-plan) have cumulative counts in `a_total,b_total`. Both arms start above zero and at least one count rises at every look.
- Quote case IDs that contain commas and counts that use thousands separators.

## Limits and assumptions

- Set the rules and look schedule before observing outcomes. A plan chosen after seeing outcomes makes a replay exploratory.
- Paired plans assume independent cases and a steady disagreement rate that is independent of which system wins each disagreement.
- The paired CLI accepts up to 1,000 disagreements in a plan and 100,000 rows in an input file. Blank lines do not count toward data-pair numbers.
- Unpaired simulations assume independent outcomes and stable rates. The z-based rules use a normal approximation.
- CSV files may be up to 4 MiB. Unpaired inputs may have up to 100 looks and 1,000,000 observations per arm.
- Choose one CSV output per run. Replay export requires exactly one source.

## Tests and reference

Run `npm test` to check the engine against a base R fixture and exhaustive short paths.
See [Validation](docs/guide.md#validation) for the optional browser test.

The guide uses the bundled [crossing example](docs/replay-pairs.csv),
[synthetic inspection cases](examples/inspection-cases.csv), and
[checkout traffic example](examples/checkout-traffic.csv).

See the [guide](docs/guide.md) for walkthroughs and limits. [MIT license](LICENSE).

Developed with AI coding assistants under the author's direction.
