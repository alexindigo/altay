# Model of the sync protocol

Altay can run on two nodes: **Home**, and an optional public **Facade**. Both
accept changes at any time, also while the connection between them is down. This
folder checks the rules by which they agree again afterwards.

It is a small program that plays both nodes, three phones, the clocks and the
network in memory. It takes random steps: phones edit, delete, move and change
sides; messages are lost, repeated or late; nodes crash; Home is restored from a
backup; the Facade is replaced; half a year passes. Then the connection works
again, everything is delivered, and the checks look for something that should
not have happened.

## What is checked

1. Both nodes show the same, and so does every phone.
2. No change that a phone was told is saved disappears without a listed reason.
3. A removed phone never gets access again.
4. No phone is shown an older state than it has seen.
5. No request waits forever.
6. A change is visible at once on the node that accepted it.
7. Access that was taken away does not come back.
8. A conflict that is deleted after its days stays deleted on both nodes, apps
   notice nothing of it, and false marks from a Facade that was taken over are
   ignored.
9. Nothing leaves the history before its 180 days are over, also when a Facade
   that was taken over forges a version that claims to replace good ones.

A listed reason is, for example, a Facade that was lost before it delivered a
change. Each is proved for the change concerned, from its own history, and
counted at the end of a run.

## What this does not prove

It finds mistakes; it cannot show that there are none. No failure in millions of
runs is good evidence for the rules, not a proof.

- It tests **the rules, not the program**. The code in `src/` has its own tests.
- It leaves out encryption, TLS, a full disk, read-only access, protocol
  versions, and how real apps behave.
- A transaction always happens completely or not at all.
- Rare things are frequent here, so the counts say nothing about real use.

## How it relates to the API

The rules are written down in a text called the Home-Facade API. Both nodes are
built from it, but it is not in this repository yet. Numbers in comments, such
as `7.2` or `8.5`, are its sections. The most important ones:

| Section | About                                             | File                         |
| ------- | ------------------------------------------------- | ---------------------------- |
| 3       | Positions and runs of a node                      | `node.ts`                    |
| 7.1-7.3 | What an edit replaces, and which version is shown | `choose.ts`, `node.ts`       |
| 7.4-7.5 | What is kept, and how conflicts are deleted       | `node.ts`                    |
| 8       | Messages between the nodes, and the full exchange | `link.ts`                    |
| 10      | After a restore                                   | `node.ts`                    |
| 11      | Phones that change between the nodes              | `node.ts`, `world.ts`        |
| 13      | The checks and the fixed cases                    | `checks.ts`, `cases.test.ts` |

The model does not share code with `src/`. That is on purpose: a mistake in one
of them does not hide in the other. **If a rule changes, change it here first**,
and build it when the model finds nothing.

## Running it

| Command                         | What it does                                                       |
| ------------------------------- | ------------------------------------------------------------------ |
| `deno task model`               | 2,000 random runs, a few seconds                                   |
| `deno test --allow-read model/` | The fixed cases. They are also part of `deno task test`            |
| `deno task model:rules`         | Breaks one rule at a time and expects to notice it, 1 to 3 minutes |
| `deno run model/enumerate.ts 8` | All sequences from one of 15 starting points, several minutes      |

For a longer search, use another first seed and more runs:

```sh
deno run model/run.ts --runs 200000 --steps 120 --seed 1000000 --clears
```

The options are at the top of `run.ts`. The largest searches so far had 1.7
million random runs and 3.0 million enumerated sequences, without a failure.

## Repeating a run

A run depends only on its seed, the number of steps and the options. When one
fails, the program removes every step that is not needed for the failure and
prints what is left, step by step, with the seed:

```sh
deno run model/run.ts --runs 1 --steps 120 --seed 1234 --clears --shrink 9 --print 9
```

In the output, `kbF3.2` is a version: written by the Facade (`F`), in its run
`kbF3`, at position 2. `H` is Home. `!!!` marks the moment when a check failed.

A change to the steps or their weights in `world.ts` gives every seed another
meaning.
