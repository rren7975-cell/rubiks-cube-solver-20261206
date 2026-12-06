# Rubik's Cube Solver — two-phase, target-driven

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rren7975-cell/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rren7975-cell/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for the make.fun bounty [rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

## What it does

`main.ts` (Node 22, no dependencies) reads every `/input/<id>/cube.txt`
facelet string (Kociemba order U R F D L B) and writes a solving move string
in the half-turn metric to `/output/<id>/solution.txt`. One run answers the
whole 10-cube set inside the 60 s wall budget.

## How it works

A from-scratch implementation of Kociemba's two-phase algorithm:

- **Cubie model** — corners/edges with twist/flip orientations, composed
  through quarter-turn tables.
- **Coordinates** — twist (3^7), flip (2^11), slice (C(12,4)) for phase 1;
  corner/edge permutations (8!) and slice permutation (4!) for phase 2.
- **Pruning tables** — breadth-first distance tables for (twist, slice),
  (flip, slice), (corner perm, slice perm) and (edge perm, slice perm),
  built at startup in ~1 s.
- **Target-driven search** — the search keeps the shortest total length
  found so far as a bound and only accepts strictly shorter solutions, so
  the answer keeps dropping while the node budget lasts instead of stopping
  at the first solution (a first two-phase solution is ~20–22 moves; the
  practice-set leaders sit at exactly the scramble length, 16–18 moves).
- **Move ordering** — at every search node the candidate moves are tried in
  passes: first the moves that lower the pruning estimate, then the ones
  that keep it, then the ones that raise it, so the search dives along
  promising prefixes first.
- **One continuous search per view** — a view's phase-1 IDA* runs its limits
  ascending exactly once per call, with the best bound tightening as
  solutions arrive. Restarting the search from the shallowest limit for
  every polish slice re-proves limits already searched and wastes most of
  the budget (the failure mode of the previous entry).
- **Two views per cube** — the drawn cube and its inverse, each searched in
  one continuous pass with a shared best bound; the budget is concentrated
  instead of spread thin across six views (measured: same practice score as
  six views at the same node budget, with a 3× larger per-view budget, so a
  first solution is found far more reliably).
- **Node-count budgets only, never the clock** — the search is rationed in
  nodes (30M for the whole run), so two executions write byte-identical
  answers. A wall-clock check exists only as an emergency stop so a slower
  machine can never time the whole run out.
- **Cleanup** — the final answer is normalised (adjacent same-face moves
  merged, commuting opposite-face `A B A^k` patterns collapsed).

## Measured results (practice set, kit scorer)

See [BENCHMARK.md](BENCHMARK.md). Practice score **702,992 / 1,000,000**,
all 10 solved, average 19.1 moves — vs the house baseline
(two-phase 1.0.0) at 585,405. The practice-set leaders tie at 838,982
(average exactly the scramble length, 17.0 moves); this entry is below
that bar — see BENCHMARK.md for the honest gap analysis.

## Run it locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Grade it the way the server does (from inside the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```
