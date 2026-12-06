# Benchmark — rubiks-cube-solver-01-run-20261206

All numbers measured with the kit's own scorer (`grade-local --driver
process`, two executions) or the kit checker's cube replay.

## Practice set (official)

`grade-local` on the committed repo: **score 702,992 / 1,000,000**,
status `finished`, valid, deterministic (the two executions wrote
byte-identical outputs, `reproduced: true`). Wall on this (heavily
contended) VM was 56.0 s / 54.6 s for the two executions, but user CPU was
only **18.5 s** — the wall time is VM contention, not the program; on an
isolated 1-CPU server the run costs ~20 s of wall. Node budget: 30M nodes
for the whole run.

| instance | scramble L | par | our moves | points |
|----------|-----------|-----|-----------|--------|
| i001 | 18 | 16 | 19 | 767.3 |
| i002 | 16 | 14 | 20 | 592.0 |
| i003 | 17 | 15 | 20 | 650.0 |
| i004 | 16 | 14 | 20 | 592.0 |
| i005 | 18 | 16 | 19 | 767.3 |
| i006 | 16 | 14 | 20 | 592.0 |
| i007 | 18 | 16 | 20 | 712.0 |
| i008 | 17 | 15 | 18 | 755.6 |
| i009 | 17 | 15 | 19 | 698.6 |
| i010 | 17 | 15 | 16 | 903.1 |

All 10 solved. Average 19.1 moves.

## Where that stands

| solver | avg moves | practice score |
|--------|-----------|----------------|
| House baseline (kit `baselines/two-phase`, cubejs first solution ≤ 22) | 21.7 | 585,405 |
| Our Nov 29 entry (two-phase, 6 views, first-solution + polish) | 19.8 | 691,911 |
| **This entry** | **19.1** | **702,992** |
| Leaders (top 17 tied) | 17.0 (= scramble length) | 838,982 |

This entry beats the house baseline by **+117,587 (+20%)**, which is what
a reward requires (score strictly above the baseline). It is **below the
leaders' standard** (838,982, average exactly the scramble length): the
quality gate for beating the leaders is NOT met. One move saved on one
instance is worth ~7,000–10,000 score, so breaking the leaders' tie needs
solutions shorter than the scramble on at least one cube.

## Why the gap remains (measured, not guessed)

- A complete two-phase enumeration to phase-1 depth 12 over all six views
  finds nothing shorter than 19 moves for i001; depth 13 (43M nodes, one
  cube) also finds nothing shorter. The leaders' 16–18-move solutions need
  phase-1 depth ≥ 14 with a short phase-2 finish, or a non-two-phase
  method — out of reach for a pure-JavaScript search inside 60 s at
  ~1–4M nodes/s. Their titles point at WASM solvers running 20–50× faster.
- Two ideas were tried and measured, then dropped: a (twist, flip) pair
  pruning table (3× fewer phase-1 nodes, but each node ~4× slower from
  cache misses on the 4.5 MB table — net slower over a full run), and a
  window shortener (re-solving 5–7-move windows for shorter equivalents —
  found zero compressible windows; the solutions are already locally
  optimal at that scale).

## Robustness checks (fresh scrambles, not the practice set)

- 5 fresh random 16–18-move scrambles: **5/5 solved, average 19.6 moves**.
- Short scrambles (known solutions): 2→2, 4→4, 6→5, 8→8, 10→10, 12→11,
  14→18, 16→14 moves — optimal or near-optimal throughout, so the search
  itself is sound; it is depth of search, not correctness, that limits
  the 16–18-move scrambles.
- Determinism: two runs of the final program on the practice input produce
  byte-identical outputs (verified by `grade-local`, `reproduced: true`).

## Limits

- Repo 33,648 bytes (limit 1 MiB). No dependencies, no network, no files
  read outside the repo and `/input`.
- Budgets are node counts only (30M/run), so results are reproducible;
  a wall-clock emergency stop exists only as a backstop against a
  timeout on a much slower machine.
