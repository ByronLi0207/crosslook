# crosslook

Crosslook helps you compare two systems tested on the same cases. It shows how checking results early changes the chance of a false positive, and when each rule would have stopped on a recorded sequence.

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
| Change the paired look schedule or target | `npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --alpha 0.05 --alternative 0.6` | [Compare rules](docs/guide.md#compare-the-monitoring-rules) |
| Show the paired options | `npx github:ByronLi0207/crosslook --help` | [Use your own pairs](docs/guide.md#work-with-your-own-pairs) |
| Explain a rounding warning | `npx github:ByronLi0207/crosslook --alternative 0.999999999999999999 --details` | [Compare rules](docs/guide.md#compare-the-monitoring-rules) |
| Plan with a case budget | `npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Show expected disagreements in a plan | `npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250 --details` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Show the budget options | `npx github:ByronLi0207/crosslook plan --help` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Save a case-budget plan | `npx github:ByronLi0207/crosslook plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250 --csv > design.csv` | [Plan a budget](docs/guide.md#plan-with-a-case-budget) |
| Replay cases from a file | `npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs docs/replay-pairs.csv` | [Replay ordered cases](docs/guide.md#replay-ordered-cases) |
| Replay the built-in cases | `npx github:ByronLi0207/crosslook --example` | [Compare rules](docs/guide.md#compare-the-monitoring-rules) |
| Show the first rejections with case IDs | `npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs examples/inspection-cases.csv \| grep 'First rejects'` | [Replay with case IDs](docs/guide.md#replay-with-case-ids) |
| Save design cutoffs | `npx github:ByronLi0207/crosslook --csv > design.csv` | [Export a design](docs/guide.md#export-a-design-or-a-replay) |
| Save the observed looks | `npx github:ByronLi0207/crosslook --example --replay-csv > replay.csv` | [Export a replay](docs/guide.md#export-a-design-or-a-replay) |
| Open the browser preview | `npm start` | [Quick start](docs/guide.md#quick-start) |
| Pick an available preview port | `PORT=0 npm start` | [Quick start](docs/guide.md#quick-start) |
| Simulate a test with independent groups | `npx github:ByronLi0207/crosslook unpaired examples/checkout-traffic.csv --baseline 0.08 --variant 0.10 --seed 42` | [Simulate an A/B plan](docs/guide.md#simulate-an-unpaired-ab-plan) |
| Change the simulation size or target | `npx github:ByronLi0207/crosslook unpaired examples/checkout-traffic.csv --baseline 0.08 --variant 0.10 --trials 1000 --alpha 0.04` | [Simulate an A/B plan](docs/guide.md#simulate-an-unpaired-ab-plan) |
| Show the simulation options | `npx github:ByronLi0207/crosslook unpaired --help` | [Simulate an A/B plan](docs/guide.md#simulate-an-unpaired-ab-plan) |
| Run the command from the clone | `npm run demo` | [Compare rules](docs/guide.md#compare-the-monitoring-rules) |
| Install the browser test dependency | `npm ci` | [Validation](docs/guide.md#validation) |
| Check the app with an installed Chrome | `CROSSLOOK_BROWSER_CHANNEL=chrome npm run test:browser` | [Validation](docs/guide.md#validation) |

## Input files

- Use UTF-8 CSV. Paired rows have `a,b` in that order, with one 0 or 1 score per system per case.
- Keep paired rows in observation order. If you add `case_id`, put it first or last and fill it for every row.
- Unpaired rows have cumulative counts in `a_total,b_total`. Both arms start above zero and at least one count rises at every look.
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
