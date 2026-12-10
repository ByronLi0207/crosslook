# Replay water-level guidance at The Battery

A coastal forecast analyst compares tide predictions (A) and Operational Forecast System (OFS) guidance (B).
Score 1 when a method is within 0.15 m of verified hourly water level. [NOAA skill assessment for this station](https://tidesandcurrents.noaa.gov/ofs/publications/CS_Techrpt_015_Req_SA_NYOFS_2002.pdf#page=32).

The records cover January 1–30, 2024 at The Battery, New York (station 8518750). Times are UTC. Levels are in meters relative to Mean Lower Low Water.
The [bundled pairs](../examples/battery-pairs.csv) are derived scores. Source data were downloaded December 10, 2026. [NOAA CO-OPS Data API](https://api.tidesandcurrents.noaa.gov/api/prod/) · [Public domain](https://tidesandcurrents.noaa.gov/disclaimers.html).

## Replay the bundled pairs

Run from the cloned repository root. Use a horizon of 493 disagreements and a stride of 25.

```sh
node scripts/demo.mjs --horizon 493 --stride 25 --pairs examples/battery-pairs.csv
```

```text
Repeated peeking has a 21.60% false-positive risk. Testing once at the end has a 4.74% risk.
Target 5.00% across 20 scheduled looks through 493 discordant pairs.
                  False positive   Power at q=0.60
Final look only            4.74%           99.37%
Repeated peeking          21.60%           99.67%
Alpha spending             4.87%           98.62%
Anytime-valid              1.16%           89.03%
q is the A-win probability among discordances. Power counts rejection in either direction.
Use --csv > design.csv to save the cutoffs for each look.

Local replay: 691 pairs, 493 discordant, 493 within the plan, 20 scheduled looks reached.
Discordant wins in the file: 18 A, 475 B. Discordant wins within the plan: 18 A, 475 B.
Success rates in the file: A 25.33%, B 91.46%. A minus B: -66.14 percentage points.
Final look only   First rejects in favor of B at discordance 493 (data pair 691, case_id "2024-01-30 23:00", 18 A wins and 475 B wins)
Repeated peeking  First rejects in favor of B at discordance 25 (data pair 25, case_id "2024-01-03 05:00", 0 A wins and 25 B wins)
Alpha spending    First rejects in favor of B at discordance 25 (data pair 25, case_id "2024-01-03 05:00", 0 A wins and 25 B wins)
Anytime-valid     First rejects in favor of B at discordance 25 (data pair 25, case_id "2024-01-03 05:00", 0 A wins and 25 B wins)
Choosing or changing the plan after seeing outcomes makes the replay exploratory.
Use --replay-csv > replay.csv to save the observed looks and cutoffs.
```

OFS passed more often. All three sequential rules crossed at the first look. The upper table gives modeled design probabilities. Adjacent hours are dependent and the horizon came from the file, so the replay is descriptive. It cannot show error size, skill at a fixed forecast lead, or performance at other stations.

## Rebuild the paired CSV

Start in an empty directory. OFS has six-minute rows and no header. Keep complete hours. This drops the first 29 hours. Decimal arithmetic preserves the inclusive tolerance.

```sh
api=https://api.tidesandcurrents.noaa.gov/api/prod/datagetter
query='station=8518750&begin_date=20240101&end_date=20240130&datum=MLLW&units=metric&time_zone=gmt&interval=h&format=csv'
for product in hourly_height predictions ofs_water_level; do
  curl -fsS "$api?product=$product&$query" -o "$product.csv"
done
python3 - > battery-pairs.csv <<'PY'
import csv
from decimal import Decimal
def levels(product):
    with open(product + ".csv", encoding="utf-8-sig", newline="") as f:
        return {t: Decimal(v) for t, v, *_ in csv.reader(f) if t.endswith(":00") and v.strip()}
observed, tide, guidance = map(levels, ("hourly_height", "predictions", "ofs_water_level"))
tol = Decimal("0.15")
print("case_id,a,b")
for t in sorted(observed.keys() & tide.keys() & guidance.keys()):
    print(t, int(abs(tide[t] - observed[t]) <= tol), int(abs(guidance[t] - observed[t]) <= tol), sep=",")
PY
```

Run the same replay on the rebuilt file. Confirm npm's install prompt if it appears.

```sh
npx github:ByronLi0207/crosslook --horizon 493 --stride 25 --pairs battery-pairs.csv
```
