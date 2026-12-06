[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ricardosuu/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ricardosuu/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# rubiks-cube-solver

A Rubik's Cube solver in one TypeScript file: Kociemba two-phase search with
pruning tables built at run time, run on three axes, spending a counted node
budget so two runs write the same bytes.

## Run

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`..`i010` and writes
`/output/<id>/solution.txt` for each, moves separated by blanks in the
half-turn metric. For local runs, `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`. Node 22, standard
library only, no install step.

## How it works

- A cubie model (corners and edges with orientations) parses the 54-letter
  Kociemba facelet string.
- Coordinates (corner twist, edge flip, slice edges, corner and edge
  permutations) with move tables and breadth-first pruning tables, all built
  at run time.
- Phase 1 by iterative deepening to the subgroup `<U, D, R2, F2, L2, B2>`,
  then phase 2 inside it, first to a solution and then to shorter ones.
- The search runs on the UD, FB and RL axes in turn, first to the best
  solution at phase-1 depth at most 11, then at phase-1 depth exactly 12.
- The whole set shares one node budget (300M nodes, about fifteen seconds
  here), counted, never the clock, so the run is deterministic.

Practice set: 671,623 of 1,000,000 (mean solution length 19.6 moves).
