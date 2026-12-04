import type { FlowDefinition } from './workflows';

export const typingRacePlatformFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "client",
      "title": "Client",
      "subtitle": "Players and watchers",
      "detail": "Shows each typed character at once, without waiting for the server. Players send small batches of input. Watchers only receive.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "gateway",
      "title": "Gateway",
      "subtitle": "Sign-in and routing",
      "detail": "Ends the encrypted connection, checks identity, limits request rates and sends each race to the instance that currently owns it.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "race",
      "title": "Race service",
      "subtitle": "One owner per race",
      "detail": "Holds the live race in memory. It is the only writer for that race: it checks input, moves progress, decides finishes and writes results.",
      "kind": "core",
      "icon": "gauge"
    },
    {
      "id": "log",
      "title": "Event log",
      "subtitle": "Replay after a crash",
      "detail": "An append-only list of accepted input per race. Input is acknowledged only after it is here, so another instance can rebuild the race.",
      "kind": "store",
      "icon": "layers"
    },
    {
      "id": "db",
      "title": "Database",
      "subtitle": "Races and results",
      "detail": "The durable record: races, participants, results, win counts and which instance owns each live race.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "channel",
      "title": "Live channel",
      "subtitle": "Latest snapshot",
      "detail": "A publish and subscribe channel carrying full race snapshots. Losing one is harmless because the next one replaces it. Results never depend on it.",
      "kind": "service",
      "icon": "radio"
    },
    {
      "id": "watch",
      "title": "Spectator service",
      "subtitle": "Fan-out to watchers",
      "detail": "Subscribes once per watched race and copies each snapshot to its watchers. It never writes race state, so watchers cannot slow racers.",
      "kind": "service",
      "icon": "send"
    }
  ],
  "edges": [
    {
      "from": "client",
      "to": "gateway",
      "label": "play, watch"
    },
    {
      "from": "gateway",
      "to": "race",
      "label": "input",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "log",
      "label": "append",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "db",
      "label": "results",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "channel",
      "label": "publish",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "channel",
      "to": "watch",
      "label": "snapshot",
      "via": [
        "b",
        "tb"
      ]
    },
    {
      "from": "gateway",
      "to": "watch",
      "via": [
        "r",
        "l"
      ],
      "dashed": true
    }
  ],
  "wide": {
    "client": {
      "x": 0,
      "y": 150
    },
    "gateway": {
      "x": 280,
      "y": 150
    },
    "race": {
      "x": 570,
      "y": 70
    },
    "log": {
      "x": 880,
      "y": 0
    },
    "db": {
      "x": 880,
      "y": 110
    },
    "channel": {
      "x": 880,
      "y": 260
    },
    "watch": {
      "x": 570,
      "y": 260
    }
  },
  "tall": {
    "client": {
      "x": 0,
      "y": 0
    },
    "gateway": {
      "x": 0,
      "y": 108
    },
    "race": {
      "x": 0,
      "y": 216
    },
    "log": {
      "x": 0,
      "y": 324
    },
    "db": {
      "x": 0,
      "y": 432
    },
    "channel": {
      "x": 0,
      "y": 540
    },
    "watch": {
      "x": 0,
      "y": 648
    }
  }
};

export const typingRaceLifecycleFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "waiting",
      "title": "Waiting",
      "subtitle": "Players join",
      "detail": "The race is listed and has free seats. Joining and leaving are allowed. The prompt text is not sent yet.",
      "kind": "human",
      "icon": "chat"
    },
    {
      "id": "countdown",
      "title": "Countdown",
      "subtitle": "Start time fixed",
      "detail": "The owner stores a start time a few seconds ahead, closes joining and sends the prompt. Every client counts down to the same server time.",
      "kind": "core",
      "icon": "radio"
    },
    {
      "id": "running",
      "title": "Running",
      "subtitle": "Input accepted",
      "detail": "Input is accepted from the start time until the time limit. Progress is pushed to players and watchers.",
      "kind": "core",
      "icon": "gauge"
    },
    {
      "id": "finalizing",
      "title": "Finalizing",
      "subtitle": "Late input settles",
      "detail": "After the last finisher or the time limit, the owner waits a short grace period equal to the largest latency credit, so a slower network cannot lose a place it earned.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "finished",
      "title": "Finished",
      "subtitle": "Results committed",
      "detail": "Ranks, speed and accuracy are written once, in one transaction, together with the win counts. After this nothing changes.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "cancelled",
      "title": "Cancelled",
      "subtitle": "No result counted",
      "detail": "Too few players at start time, everyone left, or the race could not be recovered. No win or loss is recorded.",
      "kind": "risk",
      "icon": "approve"
    }
  ],
  "edges": [
    {
      "from": "waiting",
      "to": "countdown",
      "label": "enough",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "countdown",
      "to": "running",
      "label": "start time",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "running",
      "to": "finalizing",
      "label": "done",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "finalizing",
      "to": "finished",
      "label": "commit",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "waiting",
      "to": "cancelled",
      "label": "too few",
      "via": [
        "b",
        "t"
      ],
      "dashed": true
    }
  ],
  "wide": {
    "waiting": {
      "x": 0,
      "y": 0
    },
    "countdown": {
      "x": 290,
      "y": 0
    },
    "running": {
      "x": 580,
      "y": 0
    },
    "finalizing": {
      "x": 580,
      "y": 150
    },
    "finished": {
      "x": 290,
      "y": 150
    },
    "cancelled": {
      "x": 0,
      "y": 150
    }
  },
  "tall": {
    "waiting": {
      "x": 0,
      "y": 0
    },
    "countdown": {
      "x": 0,
      "y": 108
    },
    "running": {
      "x": 0,
      "y": 216
    },
    "finalizing": {
      "x": 0,
      "y": 324
    },
    "finished": {
      "x": 0,
      "y": 432
    },
    "cancelled": {
      "x": 0,
      "y": 540
    }
  }
};

export const typingRaceInputFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "type",
      "title": "Type",
      "subtitle": "Shown at once",
      "detail": "The client draws the character and its own progress immediately, and marks it unconfirmed.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "batch",
      "title": "Send batch",
      "subtitle": "Numbered, small",
      "detail": "Input is grouped over a very short window and sent with a sequence number, the position it starts at, the text typed and the time since the start.",
      "kind": "service",
      "icon": "send"
    },
    {
      "id": "check",
      "title": "Check",
      "subtitle": "Server decides",
      "detail": "The owner drops duplicates, refuses gaps, compares the text with the prompt and rejects input that is early, late or implausible.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "append",
      "title": "Append",
      "subtitle": "Make it durable",
      "detail": "Each applied batch, mistakes included, is appended to the event log with its times, the credit applied and the owner epoch.",
      "kind": "store",
      "icon": "layers"
    },
    {
      "id": "ack",
      "title": "Acknowledge",
      "subtitle": "Confirm up to here",
      "detail": "One cumulative reply: the last sequence number applied and the confirmed position. The client rolls back anything refused.",
      "kind": "core",
      "icon": "approve"
    },
    {
      "id": "snap",
      "title": "Broadcast",
      "subtitle": "Everyone catches up",
      "detail": "On a steady tick the owner publishes one snapshot of all positions to players and watchers.",
      "kind": "service",
      "icon": "radio"
    }
  ],
  "edges": [
    {
      "from": "type",
      "to": "batch",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "batch",
      "to": "check",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "check",
      "to": "append",
      "label": "accepted",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "append",
      "to": "ack",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "append",
      "to": "snap",
      "label": "next tick",
      "via": [
        "b",
        "t"
      ]
    }
  ],
  "wide": {
    "type": {
      "x": 0,
      "y": 0
    },
    "batch": {
      "x": 290,
      "y": 0
    },
    "check": {
      "x": 580,
      "y": 0
    },
    "append": {
      "x": 580,
      "y": 140
    },
    "ack": {
      "x": 290,
      "y": 140
    },
    "snap": {
      "x": 580,
      "y": 280
    }
  },
  "tall": {
    "type": {
      "x": 0,
      "y": 0
    },
    "batch": {
      "x": 0,
      "y": 108
    },
    "check": {
      "x": 0,
      "y": 216
    },
    "append": {
      "x": 0,
      "y": 324
    },
    "ack": {
      "x": 0,
      "y": 432
    },
    "snap": {
      "x": 0,
      "y": 540
    }
  }
};

export const typingRaceRecoveryFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "lost",
      "title": "Owner stops",
      "subtitle": "Crash or cut off",
      "detail": "The instance that owns the race stops renewing its lease. Players see the connection drop and keep their unconfirmed input.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "claim",
      "title": "Claim",
      "subtitle": "Epoch goes up",
      "detail": "After the lease expires, another instance takes the race with a conditional database update that raises the owner epoch.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "seal",
      "title": "Seal",
      "subtitle": "Log takes new epoch",
      "detail": "Before reading anything, the new owner records its epoch in the log. The old owner can no longer append, so the replay misses nothing.",
      "kind": "gate",
      "icon": "layers"
    },
    {
      "id": "replay",
      "title": "Replay",
      "subtitle": "Rebuild memory",
      "detail": "It reads the race row and replays the event log in race sequence order, using the recorded credit. The same input always gives the same state.",
      "kind": "core",
      "icon": "refresh"
    },
    {
      "id": "resume",
      "title": "Reconnect",
      "subtitle": "Resend the rest",
      "detail": "Clients reconnect, are measured for round-trip time again, learn the last applied sequence number and resend everything after it. Duplicates are ignored.",
      "kind": "service",
      "icon": "send"
    },
    {
      "id": "fence",
      "title": "Fence",
      "subtitle": "Old owner refused",
      "detail": "If the old instance wakes up at any point after the seal, its log appends and result writes carry the old epoch and are rejected.",
      "kind": "risk",
      "icon": "approve"
    }
  ],
  "edges": [
    {
      "from": "lost",
      "to": "claim",
      "label": "lease ends",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "claim",
      "to": "seal",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "seal",
      "to": "replay",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "replay",
      "to": "resume",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "resume",
      "to": "fence",
      "label": "meanwhile",
      "via": [
        "sl",
        "rt"
      ],
      "dashed": true
    }
  ],
  "wide": {
    "lost": {
      "x": 0,
      "y": 0
    },
    "claim": {
      "x": 290,
      "y": 0
    },
    "seal": {
      "x": 580,
      "y": 0
    },
    "replay": {
      "x": 580,
      "y": 150
    },
    "resume": {
      "x": 290,
      "y": 150
    },
    "fence": {
      "x": 0,
      "y": 150
    }
  },
  "tall": {
    "lost": {
      "x": 0,
      "y": 0
    },
    "claim": {
      "x": 0,
      "y": 108
    },
    "seal": {
      "x": 0,
      "y": 216
    },
    "replay": {
      "x": 0,
      "y": 324
    },
    "resume": {
      "x": 0,
      "y": 432
    },
    "fence": {
      "x": 0,
      "y": 540
    }
  }
};
