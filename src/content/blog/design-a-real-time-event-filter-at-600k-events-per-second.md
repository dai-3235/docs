---
title: "Design a real-time event filter at 600K events per second"
description: "TODO: one sentence of 40 to 160 characters that names the system and what the reader will learn."
pubDate: 2026-12-13
kind: technical
tags: [system-design, concurrency, jvm]
draft: true
protected: false
---

TODO: Open with the problem in two or three sentences. Say who feels it and when.

TODO: One paragraph that says what this post covers and that it is a design, not a report on a running system.

## 1. Purpose and users

**Owner points**

- TODO: What the system is for, who uses it, and which user comes first.

**Draft**

TODO: State the purpose in one sentence, compare the user groups in a short table, and recommend which one to serve first.

## 2. Requirements

**Owner points**

- design large scale in social media with 600K qps (600K is events per second into the filter)
- TODO: The few things it must do, and what it must never get wrong.

### Functional requirements

TODO: A numbered list of what users can do.

### Non-functional requirements

TODO: A table of quality (for example response feel, availability, fairness, privacy, cost), the target in words, and why it matters.

### Out of scope

TODO: What this version deliberately does not do.

## 3. The system in one picture

**Owner points**

- TODO: The parts you already have in mind.

```mermaid
flowchart LR
  A["Client"] --> B["Service"] --> C["Store"]
```

**Draft**

TODO: One short paragraph per part, each naming the problem it solves. Remove any part a reader could skip.

## 4. Data model and stores

**Owner points**

- TODO: The main things to remember and how long to keep them.

**Draft**

TODO: A table of record, key fields, which store holds it and why. Say what is only in memory.

## 5. The core flow, from start to finish

**Owner points**

- TODO: The one journey that matters most.

```mermaid
sequenceDiagram
  participant U as User
  participant S as Service
  U->>S: Request
  S-->>U: Response
```

**Draft**

TODO: Walk through the steps, then say what happens on retry, disconnect, duplicate and partial failure.

## 6. The algorithms, step by step

**Owner points**

- how to design for the java threading, concurency ...
- TODO: The hard problems.

**Draft**

TODO: For each hard problem: the plain-words idea, the steps, what it costs, and the simpler option it beats.

## 7. Read and query paths

**Owner points**

- TODO: What people look up or watch.

**Draft**

TODO: One short subsection per path, with where the data comes from and how fresh it is.

## 8. Security, abuse and privacy

**Owner points**

- TODO: Who might cheat or misuse it, and what data is sensitive.

**Draft**

TODO: A table of risk, what the design does about it and what stays unsolved. Cover sign-in, rate limits and deletion.

## 9. The API

**Owner points**

- TODO: The main operations.

**Draft**

TODO: A table of operation, direction, input, result. Mark which calls are safe to repeat.

## 10. Technology choices

**Owner points**

- also with finagle, Finatra

**Draft**

TODO: A table of need, choice by category, alternative and why. Prefer boring, existing tools.

## 11. Scale on demand

**Owner points**

- walk through how to design and tune it from a single pod (enable threads in linux os)
- TODO: What you expect to grow first.

| Trigger | Next step | What it costs |
| --- | --- | --- |
| TODO: a measurable limit | TODO: the smallest step | TODO: the new cost |

## 12. Checking that it works

TODO: How to prove the requirements in section 2 are met: tests, measurements and failure drills.

## 13. Limits of this design

TODO: Be honest about what is weak, unproven or unfinished.

## Open questions

TODO: Decisions still needed from the owner, one per line.

## What to do on Monday

TODO: The first three steps a reader or builder can take.

## Related

TODO: Link the matching doc or post.

## Sources

TODO: Link the documentation behind every claim about another system, or remove this section.
