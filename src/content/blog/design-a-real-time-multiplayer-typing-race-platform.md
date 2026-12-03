---
title: "Design a real-time multiplayer typing race platform"
description: "A system design for a real-time typing race: players type a shared prompt, get ranked, and spectators watch progress and a leaderboard."
pubDate: 2026-12-03
kind: technical
tags: [system-design, realtime]
draft: false
protected: true
---

Design a real-time multiplayer typing race platform where players can join races, type a shared text prompt simultaneously, and be ranked by speed and accuracy, while spectators can watch live races with real-time progress updates and a leaderboard.

To be written: One paragraph that says what this post covers and that it is a design, not a report on a running system.

## 1. Purpose and users

**Owner points**

- A real-time multiplayer typing race platform.
- Users: players who race, and spectators who watch.
- To be written: Which user comes first.

**Draft**

To be written: State the purpose in one sentence, compare the user groups in a short table, and recommend which one to serve first.

## 2. Requirements

**Owner points**

- Players can join races.
- Players type a shared text prompt at the same time.
- Players are ranked by speed and accuracy.
- Spectators can watch live races with real-time progress updates and a leaderboard.
- To be written: What it must never get wrong.

### Functional requirements

To be written: A numbered list of what users can do.

### Non-functional requirements

To be written: A table of quality (for example response feel, availability, fairness, privacy, cost), the target in words, and why it matters.

### Out of scope

To be written: What this version deliberately does not do.

## 3. The system in one picture

**Owner points**

- To be written: The parts you already have in mind.

```mermaid
flowchart LR
  A["Client"] --> B["Service"] --> C["Store"]
```

**Draft**

To be written: One short paragraph per part, each naming the problem it solves. Remove any part a reader could skip.

## 4. Data model and stores

**Owner points**

- To be written: The main things to remember and how long to keep them.

**Draft**

To be written: A table of record, key fields, which store holds it and why. Say what is only in memory.

## 5. The core flow, from start to finish

**Owner points**

- To be written: The one journey that matters most.

```mermaid
sequenceDiagram
  participant U as User
  participant S as Service
  U->>S: Request
  S-->>U: Response
```

**Draft**

To be written: Walk through the steps, then say what happens on retry, disconnect, duplicate and partial failure.

## 6. The algorithms, step by step

**Owner points**

- To be written: The hard problems.

**Draft**

To be written: For each hard problem: the plain-words idea, the steps, what it costs, and the simpler option it beats.

## 7. Read and query paths

**Owner points**

- To be written: What people look up or watch.

**Draft**

To be written: One short subsection per path, with where the data comes from and how fresh it is.

## 8. Security, abuse and privacy

**Owner points**

- To be written: Who might cheat or misuse it, and what data is sensitive.

**Draft**

To be written: A table of risk, what the design does about it and what stays unsolved. Cover sign-in, rate limits and deletion.

## 9. The API

**Owner points**

- To be written: The main operations.

**Draft**

To be written: A table of operation, direction, input, result. Mark which calls are safe to repeat.

## 10. Technology choices

**Owner points**

- To be written: Anything already decided.

**Draft**

To be written: A table of need, choice by category, alternative and why. Prefer boring, existing tools.

## 11. Scale on demand

**Owner points**

- To be written: What you expect to grow first.

| Trigger | Next step | What it costs |
| --- | --- | --- |
| To be written: a measurable limit | To be written: the smallest step | To be written: the new cost |

## 12. Checking that it works

To be written: How to prove the requirements in section 2 are met: tests, measurements and failure drills.

## 13. Limits of this design

To be written: Be honest about what is weak, unproven or unfinished.

## Open questions

To be written: Decisions still needed from the owner, one per line.

## What to do on Monday

To be written: The first three steps a reader or builder can take.

## Related

To be written: Link the matching doc or post.

## Sources

To be written: Link the documentation behind every claim about another system, or remove this section.
