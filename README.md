# Two-phase Kociemba + 3-axis conjugation — avg 19.8 moves, practice 662,415/1,000,000

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/breejosua09/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/breejosua09/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [Rubik's Cube solver bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?ref=dt03mapj): one program answers all 10 cubes of a set in a single run. It implements Herbert Kociemba's two-phase algorithm from scratch, in a single self-contained `main.ts` (Node 22, no dependencies, no network).

## Method

- **Two-phase search, written from scratch.** Phase 1 reaches the subgroup of oriented corners/edges with the middle-slice edges home, tracked by corner twist (3^7), edge flip (2^11) and the slice combination (C(12,4)), pruned by two combined tables (slice×twist, slice×flip). Phase 2 solves inside the subgroup with U/D quarter turns and R/L/F/B half turns, tracked by corner permutation (8!), U/D-edge permutation (8!) and slice permutation (4!), pruned by two combined tables (slice×corner-perm, slice×edge-perm). All tables are built at startup by breadth-first search.
- **Three axes.** Two-phase is biased toward its UD axis, so each cube is also solved with the FB axis and the RL axis as the UD axis — by conjugating the cube by a whole-cube rotation (R∘C∘R⁻¹), solving, and conjugating the moves back. The shortest of the three wins.
- **Iterative deepening on total length.** Target depths are tried from 19 moves upward; inside each target the search keeps looking for a shorter total while its node budget lasts. A final pass merges adjacent same-face moves.
- **Deterministic by work, never by the clock.** Every budget is a node count, so two executions write byte-identical output.

## Results (practice set, kit's local grader)

| instance | moves | points |
|----------|-------|--------|
| i001 | 19 | 767 |
| i002 | 20 | 592 |
| i003 | 20 | 650 |
| i004 | 20 | 592 |
| i005 | 19 | 767 |
| i006 | 19 | 634 |
| i007 | 21 | 664 |
| i008 | 19 | 699 |
| i009 | 20 | 650 |
| i010 | 21 | 608 |

**Score 662,415 / 1,000,000** (house baseline two-phase 1.0.0: 585,405). All 10 instances answered and passed; two executions take 14.1 s each of the 60 s wall budget and reproduce byte for byte. On two extra randomly drawn 16–18-move sets the solver scored 673,000 and 673,000 with 10/10 solved.

## Run

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

`MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` override the paths (as the kit's local grader does).
