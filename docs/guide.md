# Crosslook guide

Compare monitoring rules, plan a case budget, replay paired cases, or simulate an unpaired A/B test.

## Quick start

The demo is a static site with no remote assets or services. For local use, clone or unpack the repository and run the following from its root with Node.js 22 or later.

```sh
npm start
```

With the default port, the preview prints this address.

```text
Crosslook is available at http://127.0.0.1:4173/
```

Open the printed address to inspect the risk curve, load a paired CSV, and export the design or replay. The `docs/` folder also works on a static web server. [Risk curve screenshot](../assets/crosslook.png).

If the default port is busy, run `PORT=0 npm start` and open the address it prints. You can also set `PORT` to a specific port. In the preview, select **Calculation details** under **Read the method** to find the method sections named in this guide.

The page opens with a default design and a synthetic replay. Change the horizon, look stride, target error rate, or alternative A-win rate. Use Inspect look or enter a scheduled discordance count to compare cumulative null risk and power through that look. The table shows two-sided power and its A-favoring and B-favoring components.

## Replay ordered cases

Clone the repository to use the bundled files or run the local script. Start from its root with the [crossing example](replay-pairs.csv).

```sh
git clone https://github.com/ByronLi0207/crosslook.git
cd crosslook
npx github:ByronLi0207/crosslook --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

```text
Repeated peeking has a 4.30% false-positive risk. Testing once at the end has a 2.15% risk.
Target 5.00% across 5 scheduled looks through 10 discordant pairs.
                  False positive   Power at q=0.60
Final look only            2.15%            4.80%
Repeated peeking           4.30%            7.59%
Alpha spending             2.34%            5.10%
Anytime-valid              0.78%            1.75%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.

Local replay: 14 pairs, 12 discordant, 10 within the plan, 5 scheduled looks reached.
Input columns: A = "a", B = "b".
Discordant wins in the file: 8 A, 4 B. Discordant wins within the plan: 6 A, 4 B.
Success rates in the file: A 64.29%, B 35.71%. A minus B: 28.57 percentage points.
Final look only   No rejection at observed looks
Repeated peeking  First rejects in favor of A at discordance 6 (data pair 7, 6 A wins and 0 B wins)
Alpha spending    No rejection at observed looks
Anytime-valid     No rejection at observed looks
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

Use a UTF-8 CSV with one row per case in observation order. The limit is 100,000 rows and 4 MiB. A data-pair number starts at one and skips blank lines. See [paired CSV rules](#work-with-your-own-pairs) for accepted headers and outcome values.

Use `--example` for the built-in replay. `--replay-csv` exits with status 1 unless you select exactly one source with `--pairs FILE` or `--example`. Choose one CSV output per run.

Prespecify the case order, rejection rule and look schedule. The synthetic example uses 14 ordered cases and a 5% target, with a look every two discordances through a 10-discordance replay window. Score classifiers A and B on the same known label for each case. Use 1 for a correct prediction and 0 for an incorrect one. The table gives example predictions consistent with four rows of the bundled CSV.

| Data pair | Known label | A predicts | B predicts | CSV row |
|---:|---|---|---|---|
| 1 | Cat | Cat | Cat | `1,1` |
| 2 | Cat | Cat | Dog | `1,0` |
| 8 | Dog | Cat | Dog | `0,1` |
| 12 | Cat | Dog | Dog | `0,0` |

Keep concordant rows so the replay can map a first rejection back to the original case. In the preview, select **Load crossing example** to replace the current plan, pending edits, and replay. **Undo example** restores them.

```sh
npm run demo -- --horizon 10 --stride 2 --pairs docs/replay-pairs.csv
```

Repeated peeking first rejects in favor of A at discordance 6, data pair 7, with six discordances favoring A. A monitor following that rule would stop there. The other three rules reach the end of the 10-discordance window without rejecting. The remaining looks in the window are retrospective for repeated peeking. Among discordances, the window has six A wins and four B wins. The full file has eight A wins and four B wins.

The success rates use every pair in the file, including pairs where both systems succeed or both fail. The percentage-point difference uses the original counts before rounding.

For a replay on public water-level records, see [The Battery case](case-battery.md).
For two classifiers scored on the same public biopsy records, see [the breast cancer diagnosis case](case-wdbc.md).
For a comparison of main and stable software branches, see [the nightly test case](case-westermo.md).

## Replay with case IDs

Run from the cloned repository root. The [synthetic inspection cases](../examples/inspection-cases.csv) compare two classifiers on the same images.

```sh
node scripts/demo.mjs --horizon 10 --stride 2 --pairs examples/inspection-cases.csv
```

The replay portion of the output shows which case first crossed a cutoff.

```text
Local replay: 14 pairs, 12 discordant, 10 within the plan, 5 scheduled looks reached.
Input columns: A = "a", B = "b", case ID = "case_id".
Discordant wins in the file: 8 A, 4 B. Discordant wins within the plan: 6 A, 4 B.
Success rates in the file: A 64.29%, B 35.71%. A minus B: 28.57 percentage points.
Final look only   No rejection at observed looks
Repeated peeking  First rejects in favor of A at discordance 6 (data pair 7, case_id "INSP-10427", 6 A wins and 0 B wins)
Alpha spending    No rejection at observed looks
Anytime-valid     No rejection at observed looks
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

You can also open this file in the browser. See [paired CSV rules](#work-with-your-own-pairs) for how to format IDs. Add `--replay-csv > replay.csv` to export the results. The last column contains the case ID for each reached look and is blank at unreached looks.

## Archive a paired replay

From the repository root, run the first command below to make `pairs.csv` from the bundled inspection export. The report saves the first crossing for the rule you chose in advance, along with the plan and full-file results. For your own ordered pairs, include a column with the original case IDs. Use `--rule fixed`, `--rule naive`, `--rule spending`, or `--rule anytime` to select the rule. Use `--score-definition` to record what a score of 1 means, including any threshold and units.

The [synthetic burr inspection export](../examples/vision-burr-inspection.csv) has 48 stamped parts. The template scores both vision versions against the metrology call. A reading of 80 µm or higher rejects a part. A is v2.8 and B is v2.7.

```sh
node scripts/vision-pairs.mjs examples/vision-burr-inspection.csv --threshold-um 80 --output pairs.csv
node scripts/demo.mjs --pairs pairs.csv --rule spending --horizon 15 --stride 5 --alpha 0.05 \
  --a-name 'Vision v2.8' --b-name 'Vision v2.7' \
  --score-definition 'Correct accept/reject call at 80 µm (reject at or above)' --report handoff.md
```

```text
Scored 48 parts at a reject threshold of 80 µm.
Wrote pairs.csv
Alpha spending: First crossing favors A at data pair 30.
Wrote report to handoff.md
```

The first crossing was at check 2 of 3 planned. The full file reached all three checks. Rates use the case count in each row. Differences are in percentage points.

| Summary | Cases | Case ID | Disagreements | A successes | B successes | A minus B (pp) |
| --- | --- | --- | --- | --- | --- | --- |
| First crossing | 30 | BRK-41030 | 10 | 27 (90.00%) | 17 (56.67%) | 33.33 |
| Full file | 48 |  | 15 | 41 (85.42%) | 32 (66.67%) | 18.75 |

Use `--report handoff.csv` for the same summary in a spreadsheet. The `Full file` row includes cases after the first crossing and lists the A and B versions next to the result columns, followed by the run settings. Columns with no values are omitted. Import numeric or date-like IDs as text to keep the original characters. Each run writes one new file.

For the archive, add the raw file name `vision-burr-inspection.csv`, the paired input checksum from `shasum -a 256 pairs.csv`, the Git SHA from `git rev-parse HEAD` in a clean checkout, and the replay command to `handoff.md`.

The conversion template reads `qa_completed_utc`, `serial_no`, `metrology_burr_um`, `vision_v27_burr_um`, and `vision_v28_burr_um`. Header case and spaces are accepted. Quote readings with thousands separators and use a decimal point. The template skips blank lines and sorts by QA completion time. Use ISO timestamps, `YYYY-MM-DD`, or `M/D/YYYY` with optional 24-hour time. Times without an offset are UTC. Ties keep input order.

If your headers differ, see the [column mapping](#review-vision-errors-by-line-and-shift) below. To save only `case_id,a,b` for a separate replay, keep the input, mapping, threshold, and a new `.csv` output path, and omit the grouped and replay options.

Save the quality checks separately. The output gives each version's counts and denominators for missed rejects and false rejects. Each error row keeps the original part ID and any `line`, `shift`, and `sku` fields.

```sh
node scripts/vision-pairs.mjs examples/vision-burr-inspection.csv --threshold-um 80 --errors --output quality-errors.csv
```

```text
v2.8 missed 5 of 16 rejects and falsely rejected 2 of 32 passes. v2.7 missed 2 of 16 rejects and falsely rejected 14 of 32 passes at 80 µm.
Wrote quality-errors.csv
```

Use `--output quality-errors.md` with `--errors` for a Markdown table. Review the missed rejects and false rejects with the usual release checks.

## Review vision errors by line and shift

From the repository root, run the grouped report on the [synthetic MES export](../examples/vision-mes-sample.csv). It contains 36 example parts from two presses and two shifts. Metrology is the reference. A reading of 80 µm or higher means reject. For a monthly review, use `--grouped` with the mapping and threshold to get counts and the parts to review. Use `--a-name` and `--b-name` to label the camera versions.

```sh
node scripts/vision-pairs.mjs examples/vision-mes-sample.csv \
  --mapping examples/vision-mes-columns.json --threshold-um 80 --grouped \
  --a-name 'Vision v3.4' --b-name 'Vision v3.3' --output quality-counts.md
```

The Markdown report is titled `Vision inspection review`.

```text
Full file: A missed 2 of 12 rejects and falsely rejected 1 of 24 passes. B missed 3 of 12 rejects and falsely rejected 16 of 24 passes.
Wrote quality-counts.md
```

Add `--rule`, `--horizon`, and `--stride` with both version labels to include a replay in the Markdown report. Alpha defaults to 0.05. The following plan checks every five disagreements through 15. Set the threshold, rule, and schedule before looking at the data.

```sh
node scripts/vision-pairs.mjs examples/vision-mes-sample.csv \
  --mapping examples/vision-mes-columns.json --threshold-um 80 --grouped \
  --rule spending --horizon 15 --stride 5 --a-name 'Vision v3.4' --b-name 'Vision v3.3' \
  --output quality.md
```

```text
Alpha spending: First crossing favors A at data pair 13. Full file: A missed 2 of 12 rejects and falsely rejected 1 of 24 passes. B missed 3 of 12 rejects and falsely rejected 16 of 24 passes.
Wrote quality.md
```

The crossing part is `BRX-28013` from lot `LOT-2811-01`. The report gives full-file and group counts together. Here are the full-file row and the row for Press-07 on the night shift.

| Line | Shift | A missed rejects | B missed rejects | A false rejects | B false rejects |
| --- | --- | --- | --- | --- | --- |
| Full file |  | 2 / 12 | 3 / 12 | 1 / 24 | 16 / 24 |
| Press-07 | Night | 2 / 3 | 0 / 3 | 0 / 6 | 4 / 6 |

Missed rejects are out of metrology rejects. False rejects are out of metrology passes. Use the group counts with your release checks. The parts to review keep their original part, lot, and item IDs. The readings column shows metrology, A, and B in µm. For `BRX-28001`, `28.2 / 30.5 / 82.1` shows why B falsely rejected it.

To open the tables in a spreadsheet, replace `--output quality.md` with `--output quality.csv`. The command writes the summary to `quality.csv` and, if there are errors, the parts to review to `quality-parts.csv`. When both files are written, both names must be unused. Import numeric or date-like IDs as text to keep the original characters. Share the Markdown report with the CSVs for the A and B versions, reject threshold, and any replay details.

Copy the [column mapping](../examples/vision-mes-columns.json) for your own UTF-8 export. Set each value to the matching CSV header. The `reference`, `a`, and `b` columns must use µm. Use the number and date formats in [Archive a paired replay](#archive-a-paired-replay). Include `line` and `shift` for grouped reports, and add `lot` and `item` when the export has them. Reuse the mapping next month. Update the camera column names when they change, and set the version labels with `--a-name` and `--b-name`.

### Check monthly vision limits

Set the reject threshold, the two error limits, and the minimum sample size before reviewing outcomes. Run from the repository root with the [synthetic monthly MES export](../examples/vision-monthly-mes.csv) and its [column mapping](../examples/vision-monthly-columns.json). The example contains 640 stamped parts from two lines and two shifts.

```sh
node scripts/vision-pairs.mjs examples/vision-monthly-mes.csv \
  --mapping examples/vision-monthly-columns.json --threshold-um 80 --grouped \
  --a-name v3.4 --b-name v3.3 --max-missed-reject-pct 5 --max-false-reject-pct 2 \
  --min-reference-parts 20 --output monthly.md
```

```text
Hold for review: 2 of 4 line and shift groups flagged. Full file: A missed 7 of 80 rejects and falsely rejected 10 of 560 passes. B missed 6 of 80 rejects and falsely rejected 71 of 560 passes.
Wrote monthly.md
```

The limits apply to the trial version A. The current version B provides comparison counts. The report checks each line and shift present in the export. Missed rejects use the number of reference rejects. False rejects use the number of reference passes. Each reference count must meet the minimum. An error rate equal to its limit is within the limit. A shift can be both over a limit and short of reference parts. Use the flagged shifts and original part IDs in your release review.

Across the file, A got 623 of 640 calls right and B got 563. The night shift on P07 still needs review. These rows show how the day shift at exactly 5% and the two flagged night shifts appear.

| Line | Shift | A missed rejects | B missed rejects | A false rejects | B false rejects | A limit check |
| --- | --- | --- | --- | --- | --- | --- |
| P04 | Day | 1 / 20 | 2 / 20 | 2 / 140 | 18 / 140 | Within limits |
| P04 | Night | 2 / 20 | 2 / 20 | 4 / 140 | 19 / 140 | Missed reject limit exceeded, False reject limit exceeded |
| P07 | Night | 4 / 20 | 1 / 20 | 2 / 140 | 16 / 140 | Missed reject limit exceeded |

Choose `--output monthly.csv` for one spreadsheet file with the run details, counts, and parts to review in separate sections. Select the parts table before applying a filter in Excel. Filter the line and shift columns to find the parts for one team. Use `Reference distance to threshold` to find parts near the cutoff on either side. The three readings and the distance are numeric and use µm. Import numeric or date-like IDs as text to keep the original characters.

The parts section includes this row for a miss 0.2 µm from the reject threshold.

```csv
Part ID,Line,Shift,Lot,Item,Error,Vision,Reference reading,A reading,B reading,Reference distance to threshold
P07-N-81118,P07,Night,LOT-2611-P07-N-05,BRKT-0712,Missed reject,A,80.2,79.8,80.4,0.2
```

Forward the one file with its run details. It includes both camera versions, the settings, the input names and SHA-256 checksums, and the Crosslook version. The code checksum covers the report script and calculation engine. To share a report without checking limits, replace the three limit options with `--handoff`. Keep both version labels. Add a replay plan as above if you set one in advance.

### Check coverage against the shift schedule

Before reviewing a camera release, list every line and shift that should send parts. Save the list as a UTF-8 CSV with `Line,Shift` headers and one row per planned group. Header case and surrounding spaces are ignored. Copy line and shift values as they appear in the MES export, including case and spaces.

From the repository root, run the check on the [synthetic MES export](../examples/vision-release-mes.csv) for 1,100 stamped brackets, its [column mapping](../examples/vision-release-columns.json), and the [synthetic schedule](../examples/vision-release-shifts.csv). The reference and both cameras measure burr height in µm.

```sh
node scripts/vision-pairs.mjs examples/vision-release-mes.csv \
  --mapping examples/vision-release-columns.json --scheduled-shifts examples/vision-release-shifts.csv \
  --threshold-um 80 --grouped --a-name FW-3.8.2 --b-name FW-3.7.6 \
  --max-missed-reject-pct 5 --max-false-reject-pct 2 --min-reference-parts 40 \
  --output release.md
```

```text
Hold for review: 1 of 6 planned line and shift groups flagged (1 missing export). Received 5 of 6 planned line and shift groups. Full file: A missed 9 of 300 rejects and falsely rejected 11 of 800 passes. B missed 9 of 300 rejects and falsely rejected 41 of 800 passes.
Wrote release.md
```

The Markdown report keeps the decision, run details, and counts together. Its group rows follow the schedule. A planned group counts as received when at least one of its parts is in the export. The error limits and minimum reference counts apply to each received planned group. `Missing export` means a scheduled group has no parts in the file. A header-only MES export marks all planned groups as missing. A group marked `Not on schedule` came in the export and was absent from the schedule. Both cases put the release under review.

The night shift on PR18 is at the 5% missed-reject limit. The report holds for the missing night shift on PR24.

| Line | Shift | A missed rejects | B missed rejects | A false rejects | B false rejects | A limit check |
| --- | --- | --- | --- | --- | --- | --- |
| PR18 | Night | 3 / 60 | 2 / 60 | 2 / 160 | 10 / 160 | Within limits |
| PR24 | Night | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | Missing export |

For Excel or Power Query, use the same inputs and limits with separate tables.

```sh
node scripts/vision-pairs.mjs examples/vision-release-mes.csv \
  --mapping examples/vision-release-columns.json --scheduled-shifts examples/vision-release-shifts.csv \
  --threshold-um 80 --grouped --a-name FW-3.8.2 --b-name FW-3.7.6 \
  --max-missed-reject-pct 5 --max-false-reject-pct 2 --min-reference-parts 40 \
  --split-csv --output release.csv
```

`release.csv` gives the count and denominator columns for each group. The `Full file` total has an empty shift. `release-parts.csv` lists errors from both versions with the original trace keys and readings in µm. `Lot` and `Item` appear when the parts have values for those keys. A run with no errors writes a header-only parts file. Import numeric or date-like IDs as text.

```csv
Part ID,Line,Shift,Lot,Item,Error,Version with error,Reference reading (µm),A reading (µm),B reading (µm),Reference distance to threshold (µm)
SYN-00101,PR12,Day,SYN-LOT-PR12-D-01,SYN-BRKT-0120,Missed reject,FW-3.8.2,80.2,79.8,80.4,0.2
```

`release-run.md` gives the decision, coverage, file names and checksums, version labels, and settings. Keep it with the two CSVs. Use new output names for each run.

### Reconcile work orders by production date

Compare a local MES export with a local work order list before signing off on a camera change. The [synthetic MES export](../examples/vision-weekly-mes.csv) contains 792 inspections across three production days. The [synthetic plan](../examples/vision-weekly-orders.csv) calls for 864 parts across 12 work orders. Run this command from the repository root with the [example column mapping](../examples/vision-weekly-columns.json).

```sh
node scripts/vision-pairs.mjs examples/vision-weekly-mes.csv \
  --mapping examples/vision-weekly-columns.json --work-orders examples/vision-weekly-orders.csv \
  --threshold-um 80 --grouped --a-name FW-3.9.1 --b-name FW-3.6.7 \
  --max-missed-reject-pct 5 --max-false-reject-pct 2 --min-reference-parts 30 \
  --output weekly.md
```

```text
Hold for review: 1 work order needs review. All 4 line and shift groups meet A's limits and sample minimum. Received 11 of 12 planned work orders. Matched 792 of 864 planned parts. Full file: A missed 7 of 198 rejects and falsely rejected 11 of 594 passes. B missed 22 of 198 rejects and falsely rejected 77 of 594 passes. Planned quantity column: "Planned_Quantity".
Wrote weekly.md
```

| Production date | Line | Shift | Work order | Finding | Planned parts | Received parts |
| --- | --- | --- | --- | --- | --- | --- |
| 12/8/2026 | P22 | Night | SB-08-P22-N | Missing work order | 72 | 0 |

Use these columns in your work order CSV. Choose one header per required field.

| Field | Accepted headers |
| --- | --- |
| Production date | `Production_Date` or `Production date` |
| Line | `Press_ID` or `Line` |
| Shift | `Production_Shift` or `Shift` |
| Work order | `Work_Order_Lot`, `Work order`, or `Lot` |
| Planned parts (optional) | `Planned_Quantity`, `Planned parts`, `Qty`, `Quantity`, or `qty_ordered` |

`Planned_Quantity` takes precedence when other quantity columns are present. If it is absent, use at most one of the other listed headers for planned counts and give unrelated columns different names, such as `Completed_Quantity`. The command and the saved report show which header supplied the planned counts.

Use one plan row per production date, line, shift, and work order, and one MES row per inspected part. Map `production_date` and `lot` to the MES production day and work order headers. The production day is the day assigned to the shift. For an overnight shift, use the assigned production day even if inspection finishes the next morning. The `time` mapping is optional for the reconciliation and required for a replay.

Save both files as UTF-8 CSV. Header case and spaces are accepted, and blank lines are skipped. Use `YYYY-MM-DD`, `YYYY/MM/DD`, or `M/D/YYYY` for production dates. The report shows the original dates and IDs. Line, shift, and work order values must match exactly. Enter planned counts as positive whole numbers. Quote numbers with thousands separators and use a decimal point for fractional readings in µm. Omit the planned quantity column or leave individual quantities blank to check whether those orders arrived.

An order is received when at least one of its parts is in the MES file. Missing orders, short receipts, excess parts, and unplanned orders all put the release under review. The matched part total counts up to the planned quantity on each order that has one. Surplus parts cannot fill another order's shortage. The report also checks the camera limits by received line and shift across the full window.

Use `--output weekly.csv` for a single UTF-8 spreadsheet file with the decision and settings above the tables. Import ID columns as text in Excel if they contain leading zeros. The findings table includes `Planned parts` when at least one finding has a planned count. Use a fresh output path. The work order list supplies the plan, so use this option on its own without `--scheduled-shifts` or `--split-csv`.

## Plan with a case budget

This example has 40% pilot disagreement, an eight-point accuracy gain, and a budget of 250 paired cases. Run from the cloned repository root.

```sh
node scripts/demo.mjs plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250
```

```text
Chance of reaching 100 discordant pairs within 250 cases: 52.40%.
Pilot disagreement 40.00%. Accuracy change for A minus B: 8.00 percentage points.
The false-positive target is 5.00% across 100 scheduled looks through the horizon.
Rule              False positive   Fits target   Power at horizon   Power by case cap
Final look only            3.52%           Yes             46.21%              24.21%
Repeated peeking          22.73%            No             66.96%              65.87%
Alpha spending             4.92%           Yes             42.88%              41.18%
Anytime-valid              2.76%           Yes             23.57%              22.69%
Use --csv > design.csv to save the cutoffs for each look.
```

Of the rules within the 5% target, alpha spending has the highest power by 250 cases. Final-only testing has the highest power if all 100 discordant pairs are available. The plan assumes independent cases and a steady disagreement rate that is independent of which system wins each disagreement.

Run `npx github:ByronLi0207/crosslook plan --help` for options. Add `--details` to the budget comparison to see expected discordances without the case cap. See **Planning examples** on the method page for how the cap changes power.

Use `--pilot-discordance` for the fraction of matched cases that are discordant, `--paired-lift` for the signed A-minus-B accuracy difference, and `--case-cap` for the total number of cases you can collect. Set `--horizon`, `--stride`, and `--alpha` before inspecting outcomes. With 35% pilot discordance and a seven-point lift, `q = 0.60`. The following schedule reaches 100 discordances by 320 cases with 92.95% probability. Alpha spending has 44.75% capped power, the highest among the rules within the 5% ceiling.

```sh
npm run demo -- plan --pilot-discordance 0.35 --paired-lift 0.07 \
  --case-cap 320 --horizon 100 --stride 5 --alpha 0.05
```

### Save the cutoffs for each look

Use `--csv` to export the cutoffs and crossing probabilities for each scheduled look. Run the 250-case plan from the repository root to save its cutoffs.

```sh
node scripts/demo.mjs plan --pilot-discordance 0.4 --paired-lift 0.08 --case-cap 250 --csv > design.csv
```

The export writes 400 data rows to `design.csv`. Here are the header and first row.

```csv
horizon,stride,alpha,alternative,policy,discordances,lower_a_wins,upper_a_wins,null_first,null_cumulative,alt_first,alt_cumulative,alt_first_a,alt_first_b,alt_cumulative_a,alt_cumulative_b,null_endpoint,alt_endpoint,alt_endpoint_a,alt_endpoint_b,fits_ceiling
100,1,0.05,0.6,fixed,1,,,0,0,0,0,0,0,0,0,zero,zero,zero,zero,true
```

The CSV omits the case cap, the chance of reaching the horizon, and power by the cap. Run the budget comparison without `--csv` for those figures. To export cutoffs for the 320-case plan, use its settings.

```sh
node scripts/demo.mjs plan --pilot-discordance 0.35 --paired-lift 0.07 \
  --case-cap 320 --horizon 100 --stride 5 --alpha 0.05 --csv > design.csv
```

The final row for each policy gives its `fits_ceiling` flag through the full plan. See **CSV columns** on the method page.

## Compare the monitoring rules

A pair is discordant when one system scores 1 and the other scores 0. Under no difference, each discordance is equally likely to favor A or B. Power assumes a fixed A-win probability among discordances.

Set the discordance limit with `--horizon`, the spacing between looks with `--stride`, the false-positive target with `--alpha`, and the A-win probability with `--alternative`. Use fractions for probabilities. See **Four rejection rules** on the method page.

To run the default numerical example from the repository root:

```sh
npm run demo
```

In the [default output](../README.md#run-the-comparison), compare each false-positive rate with the 5% target. Repeated peeking applies the ordinary cutoff at every look and raises the risk to 22.73%. The power column shows the chance of rejection when A wins 60% of the disagreements.

Run `npm run demo -- --example` to replay the built-in sequence. Repeated peeking first rejects on discordance 6, corresponding to pair 8. The other rules never reject on this replay.

## Work with your own pairs

Use `a` and `b` for the two outcomes and `case_id` for an optional unique ID. Columns can appear in any order, and unrelated named columns are ignored. Include one field per header in each data row. Give each outcome as `0` or `1`, `true` or `false`, `yes` or `no`, or `pass` or `fail`. Outcome text is case-insensitive. Keep leading zeros in IDs. Enclose fields containing commas, line breaks, or quotes in double quotes and double any interior quotes. [Four-row example CSV](example-pairs.csv).

Automatic matching checks the exact standard header first, then case or spacing variants such as `Case ID`, then the corresponding fallback `v1_correct`, `v2_correct`, or `sample_id`. To resolve competing names, rename the intended column to the standard spelling or select it in the CLI with `--a-column`, `--b-column`, or `--id-column`. Pass the exact header text and quote names with spaces. The CLI summary, browser replay, and Markdown report show the columns used. CSV commands show them on standard error.

Test exports can use `Passed` and `Failed` directly. Match rows by test case and configuration, and supply pairs with a recorded outcome in both runs. A status such as `Not Executed` needs review before you include that case.

```sh
(
  export_csv=$(mktemp) || exit 1
  trap 'rm -f "$export_csv"' EXIT
  cat > "$export_csv" <<'CSV'
Test Case ID,Candidate Outcome,Baseline Outcome,Configuration
0042,Passed,Failed,"checkout, smoke"
0043,Passed,Failed,checkout
0044,Passed,Passed,checkout
CSV
  node scripts/demo.mjs --pairs "$export_csv" --horizon 2 --stride 1 \
    --id-column 'Test Case ID' --a-column 'Candidate Outcome' --b-column 'Baseline Outcome'
)
```

```text
Local replay: 3 pairs, 2 discordant, 2 within the plan, 2 scheduled looks reached.
Input columns: A = "Candidate Outcome", B = "Baseline Outcome", case ID = "Test Case ID".
Discordant wins in the file: 2 A, 0 B. Discordant wins within the plan: 2 A, 0 B.
```

Use `--success-value LABEL --failure-value LABEL` when both outcome columns use the same two custom labels. These labels replace the defaults for that file. Matching ignores case and surrounding whitespace and accepts canonically equivalent Unicode spellings.

```sh
printf 'Document ID,Current Audit Result,Proposed Audit Result\n00460,Match,Match\n00461,Mismatch,Match\n' > routing-audit.csv
node scripts/demo.mjs --pairs routing-audit.csv --id-column 'Document ID' \
  --a-column 'Current Audit Result' --b-column 'Proposed Audit Result' \
  --success-value Match --failure-value Mismatch --failures-csv
```

```csv
data_pair_index,a,b,case_id
2,0,1,00461
```

When your paired CLI export has reviewed values such as a return disposition code, use `--reference-column HEADER` with the exact reviewed column header to score each system against that value on the same row. All three values must be nonblank, matches are case- and whitespace-sensitive, and this mode uses its own scoring in place of custom success and failure labels.

```sh
(
  returns_csv=$(mktemp) || exit 1
  trap 'rm -f "$returns_csv"' EXIT
  printf 'Return Line ID,Current Disposition,Pilot Disposition,Reviewed Disposition\n0001,RS,RS,RS\n0002,SC,RF,RF\n0003,RF,RV,SC\n' > "$returns_csv"
  node scripts/demo.mjs --pairs "$returns_csv" --id-column 'Return Line ID' \
    --a-column 'Current Disposition' --b-column 'Pilot Disposition' \
    --reference-column 'Reviewed Disposition' --failures-csv --context-column 'Reviewed Disposition'
)
```

```csv
data_pair_index,a,b,case_id,context
2,0,1,0002,RF
3,0,0,0003,SC
```

For cumulative arm counts, see [Simulate an unpaired A/B plan](#simulate-an-unpaired-ab-plan).

For a semicolon-separated paired export, pass `--delimiter semicolon` and quote fields containing semicolons or line breaks. Use the same outcome values as for comma-delimited input. The CSV exports use commas.

```sh
printf 'Ticket;a;b;Reference reading\n0008;1;0;123,450\n0009;1;1;70,001\n' > meter-reads.csv
node scripts/demo.mjs --pairs meter-reads.csv --delimiter semicolon --id-column Ticket --failures-csv
```

```csv
data_pair_index,a,b,case_id
1,1,0,0008
```

For a UTF-8 tab-delimited export, pass `--delimiter tab`. The same header and outcome rules apply, and the export still uses commas.

```sh
printf 'Timepoint ID\tRoute ID\ta\tb\n07081-18\t007\t1\t1\n07092-18\t007\t0\t1\n' > timepoints.tsv
node scripts/demo.mjs --pairs timepoints.tsv --delimiter tab --group-csv 'Route ID'
```

```csv
group,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant
007,2,1,2,50.00,100.00,1
```

If an ID repeats, check the two reported lines and remove the duplicate row or give distinct cases distinct IDs. If distinct cases intentionally share an ID, pass `--allow-duplicate-case-ids` with `--pairs` or confirm that file in the browser. Every row then counts as a separate case.

A discordance is a pair where A and B differ. Concordances remain in the original pair count. A look happens after a scheduled number of discordant pairs, and the horizon is always a scheduled look. The CLI summary gives discordant win counts and the first rejection by rule. The browser also shows the ordinary fixed-look p-value and e-value at each observed look, with inclusive cutoffs at first rejections. Both show the case ID at each first rejection when available, alongside the one-based data-pair index, which skips blank lines. CSV validation errors use physical file line numbers. If the file ends early, only observed looks receive replay statistics. Design choices made after seeing outcomes make the replay exploratory.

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

## Export a design or a replay

In the browser, **Download design CSV** saves one row per rule and scheduled look. Generate the default design in a terminal with `node scripts/demo.mjs --csv > design.csv`. See [how to save cutoffs for a case budget](#save-the-cutoffs-for-each-look) or **CSV columns** on the method page.

From the repository root, export the built-in replay to a CSV file.

```sh
node scripts/demo.mjs --example --replay-csv > replay.csv
```

The export writes 400 data rows to `replay.csv`. Here are the header and first row.

```csv
horizon,stride,alpha,alternative,policy,discordances,look_reached,data_pair_index,a_wins,fixed_look_p_value,e_value,lower_a_wins,upper_a_wins,first_crossing
100,1,0.05,0.6,fixed,1,true,2,1,1,1,,,false
```

In the browser, **Download replay CSV** saves the observed results along with the schedule and cutoffs in use. If the input supplies case IDs, the replay CSV adds `case_id` with the ID of the pair that reached each look. Unreached looks have a blank ID. Export the crossing example from the terminal with this command.

```sh
node scripts/demo.mjs --replay-csv --horizon 10 --stride 2 --pairs docs/replay-pairs.csv > replay.csv
```

For a follow-up list, `--failures-csv` exports every case with a `0` in either outcome, including `0,0`, across the full input in order. The one-based `data_pair_index` skips blank lines and `case_id` is included when supplied (import it as text to preserve leading zeros).

```sh
node scripts/demo.mjs --pairs examples/inspection-cases.csv --failures-csv > follow-up.csv
sed -n '1,2p;8,9p' follow-up.csv
```

```csv
data_pair_index,a,b,case_id
2,1,0,INSP-10422
8,0,1,INSP-10428
9,0,0,INSP-10429
```

Add `--context-column HEADER` to the failure export to carry one original field, such as the shelfmark for a rescan. Select its exact source header. The export appends a `context` column and preserves empty fields.

```sh
printf 'Capture ID,Shelfmark,a,b\n0071,MAP-04 / folio 13,1,1\n0072,MAP-04 / folio 14,0,1\n' > captures.csv
node scripts/demo.mjs --pairs captures.csv --id-column 'Capture ID' --failures-csv --context-column Shelfmark
```

```csv
data_pair_index,a,b,case_id,context
2,0,1,0072,MAP-04 / folio 14
```

Use `--group-csv HEADER` for descriptive counts and percentage rates by an exact source header across the full file. Groups are listed in first-seen order, and every row needs a group value. Import the `group` column as text to preserve labels such as route codes with leading zeros.

```sh
printf 'Lane,a,b\nUrban AM,1,1\nRegional PM,0,1\nUrban AM,1,0\n' > deliveries.csv
node scripts/demo.mjs --pairs deliveries.csv --group-csv Lane
```

```csv
group,pairs,a_successes,b_successes,a_success_pct,b_success_pct,discordant
Urban AM,2,2,1,100.00,50.00,1
Regional PM,1,0,1,0.00,100.00,1
```

Use one export flag per CLI invocation. You can also export from the command fetched by `npx`.

```sh
npx github:ByronLi0207/crosslook --csv > design.csv
npx github:ByronLi0207/crosslook --example --replay-csv > replay.csv
```

## Simulate an unpaired A/B plan

Give the planned cumulative observations at each look in a UTF-8 CSV with columns `a_total,b_total`. Both arms need observations at the first look. Counts may stay level but at least one arm must advance at each look. Extra columns are ignored. Quote counts with thousands separators. Use up to 4 MiB, 100 looks, and 1,000,000 observations per arm. The [checkout traffic example](../examples/checkout-traffic.csv) models conversion rising from 8% to 10%.

```sh
npx github:ByronLi0207/crosslook unpaired examples/checkout-traffic.csv --baseline 0.08 --variant 0.10 --seed 42
```

```text
Simulated unpaired A/B: 20,000 trials per scenario, seed 42.
4 looks through 3,700 A and 3,100 B observations.
Target 5.00%. Null A=B=8.00%; alternative A=8.00%, B=10.00%.
Rule                         False positive             Power (95% Monte Carlo intervals for both)
Final look only              5.11% [4.81%, 5.42%]       81.57% [81.02%, 82.10%]
Repeated peeking             12.42% [11.97%, 12.88%]    85.49% [84.99%, 85.97%]
Bonferroni split over looks  3.58% [3.33%, 3.85%]       70.38% [69.74%, 71.01%]
Anytime-valid                1.33% [1.18%, 1.50%]       59.99% [59.31%, 60.67%]
```

Set the rates and look schedule before collecting outcomes. The simulation assumes independent outcomes and stable arm rates. The z-based rules use a normal approximation. See the [two-sided block e-process](https://doi.org/10.1016/j.jspi.2023.106116).

The Bonferroni split gives each scheduled look a share of the false-positive target equal to the number of new observations at that look divided by the planned total. With valid per-look p-values, the sum of the thresholds bounds the chance of any false positive, even when looks reuse data. The pooled z tests use approximate p-values, which can miss that target in finite samples.

Set `--trials` to change the number of simulations per scenario and `--alpha` to change the false-positive target. Run `npx github:ByronLi0207/crosslook unpaired --help` for options.

## Rules and assumptions

- Final only and repeated peeking. Both use the two-sided conditional exact McNemar test. Repeated peeking applies the ordinary threshold at every scheduled look.
- Linear alpha spending. The share of the false-positive budget available by each check matches the share of planned discordant pairs seen so far. The chance of a false positive by that check stays within that share. A and B need the same number of wins to cross the cutoff. Set the final discordance count and check schedule before you start.
- Anytime-valid. The rule rejects when its evidence score (e-value) is at least `1 / alpha`, where `alpha` is the false-positive target. The score starts at 1 and averages the evidence over all possible A-win probabilities with equal weight. The chart shows the chance of rejection by each check on the shared schedule.

The null requires the A/B sign of each discordance to be fair conditional on the preceding history. The alternative uses independent signs with a constant A-win probability among discordances. This probability is distinct from the marginal success rate or absolute lift. The tool covers one matched endpoint with two-sided rules. The CLI and browser accept a paired horizon of up to 1,000 discordances and up to 100,000 CSV input rows and 4 MiB per file. The browser accepts alpha values from 1% through 20%. Design inputs should be fixed before examining data. For the paired rules, independent-arm tests, clustered dependence, unblinded reordering, missing pair outcomes, and multiplicity across endpoints require other methods.

## Validation

Run the Node checks with Node.js 22 or later.

```sh
npm test
```

For the optional browser checks, install the development dependency and use an existing Google Chrome installation.

```sh
npm ci
CROSSLOOK_BROWSER_CHANNEL=chrome npm run test:browser
```

`npm test` runs an exhaustive short-path check and tests boundaries, replay, CSV, and numerical results. The checked-in base R fixture uses `binom.test`, `pbinom`, `lbeta`, and an independently written survivor convolution for seven configurations. One test reproduces the two-sided exact p-value of 0.0703 (rounded) from Fagerland et al.'s worked example. [Primary paper](https://doi.org/10.1186/1471-2288-13-91).

## Related tools

- Use gsDesign in R to [calculate exact binomial crossing probabilities](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsBinomialExact.Rd) or [set group-sequential boundaries](https://github.com/keaven/gsDesign/blob/v3.11.0/man/gsDesign.Rd).
- Use [sequential-analysis](https://pypi.org/project/sequential-analysis/0.1.0/#methods) for sequential sign tests in Python.
- Use [@elastic/statistics](https://unpkg.com/@elastic/statistics%400.0.4/README.md) for fixed-look exact, mid-p, or asymptotic McNemar tests.

## For maintainers

GitHub Actions runs the unit tests on Node 22 and 24. On Node 22 it also checks that the installed CLI runs. It checks the web app and CSV workflow in Chromium by default. When starting the workflow manually, you can choose Firefox or WebKit. The app, CLI, and Node tests have no npm runtime dependencies. R is needed only to regenerate the test fixture.

Use `--details` to see the CLI warning when an A-win or B-win probability rounds to 0 or 1. This example triggers the warning.

```sh
npx github:ByronLi0207/crosslook --alternative 0.999999999999999999 --details
```
