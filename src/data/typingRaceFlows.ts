import type { FlowDefinition } from './workflows';

export const typingRacePlatformFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "client",
      "title": "Client",
      "subtitle": "Players and watchers",
      "detail": "Draws typing at once and applies the freeze itself. Players send small batches. Watchers only receive.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "gateway",
      "title": "Gateway",
      "subtitle": "Auth, limits, routing",
      "detail": "Stateless. Ends the connection, checks identity, limits request rates and sends each race to its owner.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "race",
      "title": "Race server",
      "subtitle": "Owns races in memory",
      "detail": "The single authority for each of its races: judges input, applies freezes, decides the winner. Also runs the matcher loop.",
      "kind": "core",
      "icon": "gauge"
    },
    {
      "id": "queue",
      "title": "Redis queue",
      "subtitle": "Sorted set",
      "detail": "One queue per language and skill bucket. A script takes 2 to 8 players atomically.",
      "kind": "service",
      "icon": "layers"
    },
    {
      "id": "stream",
      "title": "Redis Streams",
      "subtitle": "Event log per race",
      "detail": "Every judged input, appended before it is acknowledged, so another server can replay the race.",
      "kind": "store",
      "icon": "layers"
    },
    {
      "id": "db",
      "title": "PostgreSQL",
      "subtitle": "Source of truth",
      "detail": "Passages, races, results, scores and the owner lease. Transactions keep results strongly consistent.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "board",
      "title": "Redis leaderboard",
      "subtitle": "Sorted set",
      "detail": "Total points per player for each language. Rebuilt from PostgreSQL if lost.",
      "kind": "store",
      "icon": "table"
    },
    {
      "id": "pubsub",
      "title": "Redis Pub/Sub",
      "subtitle": "Live snapshots",
      "detail": "Carries complete snapshots of watched races. Delivery is at most once, so results never depend on it.",
      "kind": "service",
      "icon": "radio"
    },
    {
      "id": "watch",
      "title": "Spectator server",
      "subtitle": "Fan-out",
      "detail": "Subscribes once per watched race and streams snapshots to watchers. It cannot slow the racers.",
      "kind": "service",
      "icon": "send"
    }
  ],
  "edges": [
    {
      "from": "client",
      "to": "gateway",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "gateway",
      "to": "race",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "queue",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "stream",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "db",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "board",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "race",
      "to": "pubsub",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "pubsub",
      "to": "watch",
      "via": [
        "b",
        "tb"
      ],
      "label": "snapshot"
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
      "y": 190
    },
    "gateway": {
      "x": 235,
      "y": 190
    },
    "race": {
      "x": 470,
      "y": 190
    },
    "queue": {
      "x": 755,
      "y": 0
    },
    "stream": {
      "x": 755,
      "y": 95
    },
    "db": {
      "x": 755,
      "y": 190
    },
    "board": {
      "x": 755,
      "y": 285
    },
    "pubsub": {
      "x": 755,
      "y": 390
    },
    "watch": {
      "x": 470,
      "y": 390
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
    "queue": {
      "x": 0,
      "y": 324
    },
    "stream": {
      "x": 0,
      "y": 432
    },
    "db": {
      "x": 0,
      "y": 540
    },
    "board": {
      "x": 0,
      "y": 648
    },
    "pubsub": {
      "x": 0,
      "y": 756
    },
    "watch": {
      "x": 0,
      "y": 864
    }
  }
};

export const typingRaceJourneyFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "pick",
      "title": "Pick language",
      "subtitle": "Join the queue",
      "detail": "PUT /matches/current adds the player to the Redis queue for the language and skill bucket.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "match",
      "title": "Match",
      "subtitle": "2 to 8 players",
      "detail": "A matcher takes players from the queue, creates the race in PostgreSQL and becomes its owner. Players poll and receive a socket ticket.",
      "kind": "service",
      "icon": "route"
    },
    {
      "id": "count",
      "title": "Countdown",
      "subtitle": "Passage and start",
      "detail": "Clients connect, exchange clock pings, receive the passage and count down to the same server time.",
      "kind": "service",
      "icon": "radio"
    },
    {
      "id": "race",
      "title": "Race",
      "subtitle": "Type and freeze",
      "detail": "Input is judged by the owner. Wrong characters freeze the player. Everyone sees progress and errors.",
      "kind": "core",
      "icon": "gauge"
    },
    {
      "id": "finish",
      "title": "Finish",
      "subtitle": "Fair winner",
      "detail": "The earliest credited time wins, and is final once the latency window has passed.",
      "kind": "gate",
      "icon": "approve"
    },
    {
      "id": "result",
      "title": "Results",
      "subtitle": "Commit and rank",
      "detail": "One transaction writes ranks and points. The Redis leaderboard is then set to the new totals.",
      "kind": "store",
      "icon": "database"
    }
  ],
  "edges": [
    {
      "from": "pick",
      "to": "match",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "match",
      "to": "count",
      "via": [
        "r",
        "l"
      ]
    },
    {
      "from": "count",
      "to": "race",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "race",
      "to": "finish",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "finish",
      "to": "result",
      "via": [
        "sl",
        "rt"
      ]
    }
  ],
  "wide": {
    "pick": {
      "x": 0,
      "y": 0
    },
    "match": {
      "x": 290,
      "y": 0
    },
    "count": {
      "x": 580,
      "y": 0
    },
    "race": {
      "x": 580,
      "y": 150
    },
    "finish": {
      "x": 290,
      "y": 150
    },
    "result": {
      "x": 0,
      "y": 150
    }
  },
  "tall": {
    "pick": {
      "x": 0,
      "y": 0
    },
    "match": {
      "x": 0,
      "y": 108
    },
    "count": {
      "x": 0,
      "y": 216
    },
    "race": {
      "x": 0,
      "y": 324
    },
    "finish": {
      "x": 0,
      "y": 432
    },
    "result": {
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
      "detail": "The client compares with the passage. Right moves forward; wrong freezes for 1 second.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "batch",
      "title": "Send batch",
      "subtitle": "Every 50ms",
      "detail": "Sequence number, position, text and time since the start. A wrong or last character is sent at once.",
      "kind": "service",
      "icon": "send"
    },
    {
      "id": "check",
      "title": "Judge",
      "subtitle": "Owner, in memory",
      "detail": "Drops duplicates, refuses gaps, checks the passage, ignores input typed while frozen and bounds the time.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "append",
      "title": "Append",
      "subtitle": "Redis Streams",
      "detail": "A Lua script checks the owner epoch and adds the entry to the race stream.",
      "kind": "store",
      "icon": "layers"
    },
    {
      "id": "ack",
      "title": "Acknowledge",
      "subtitle": "To the typist",
      "detail": "Last sequence applied, confirmed position and any freeze time left.",
      "kind": "core",
      "icon": "approve"
    },
    {
      "id": "snap",
      "title": "Snapshot",
      "subtitle": "To everyone",
      "detail": "Every player's position, errors and freeze, sent to racers directly and to watchers through Pub/Sub.",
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
      "via": [
        "b",
        "t"
      ],
      "label": "accepted"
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
      "via": [
        "b",
        "t"
      ],
      "label": "next tick"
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

export const typingRacePlayerFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "waiting",
      "title": "Queued",
      "subtitle": "Waiting for a match",
      "detail": "The player is in a Redis queue.",
      "kind": "human",
      "icon": "chat"
    },
    {
      "id": "countdown",
      "title": "Countdown",
      "subtitle": "Passage received",
      "detail": "The player has the passage and start time. Typing is not accepted yet.",
      "kind": "service",
      "icon": "radio"
    },
    {
      "id": "racing",
      "title": "Racing",
      "subtitle": "Typing",
      "detail": "Each correct character moves the player forward.",
      "kind": "core",
      "icon": "gauge"
    },
    {
      "id": "frozen",
      "title": "Frozen",
      "subtitle": "1 second",
      "detail": "Entered on a wrong character. Keys do nothing. The client ends the freeze on its own clock.",
      "kind": "risk",
      "icon": "shield"
    },
    {
      "id": "finished",
      "title": "Finished",
      "subtitle": "Rank decided",
      "detail": "The last character was typed. The rank is provisional until the latency window passes.",
      "kind": "gate",
      "icon": "approve"
    },
    {
      "id": "unfinished",
      "title": "Unfinished",
      "subtitle": "Time up or left",
      "detail": "Ranked after all finishers, by position and then fewer errors.",
      "kind": "store",
      "icon": "database"
    }
  ],
  "edges": [
    {
      "from": "waiting",
      "to": "countdown",
      "via": [
        "r",
        "l"
      ],
      "label": "matched"
    },
    {
      "from": "countdown",
      "to": "racing",
      "via": [
        "r",
        "l"
      ],
      "label": "start"
    },
    {
      "from": "racing",
      "to": "frozen",
      "via": [
        "sl",
        "rt"
      ],
      "label": "wrong"
    },
    {
      "from": "frozen",
      "to": "racing",
      "via": [
        "b",
        "tb"
      ],
      "label": "1s passed",
      "tallVia": [
        "r",
        "rt"
      ],
      "dashed": true
    },
    {
      "from": "racing",
      "to": "finished",
      "via": [
        "r",
        "l"
      ],
      "label": "finish"
    },
    {
      "from": "racing",
      "to": "unfinished",
      "via": [
        "r",
        "l"
      ],
      "label": "time up",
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
    "racing": {
      "x": 580,
      "y": 0
    },
    "frozen": {
      "x": 290,
      "y": 170
    },
    "finished": {
      "x": 880,
      "y": 0
    },
    "unfinished": {
      "x": 880,
      "y": 170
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
    "racing": {
      "x": 0,
      "y": 216
    },
    "frozen": {
      "x": 0,
      "y": 324
    },
    "finished": {
      "x": 0,
      "y": 432
    },
    "unfinished": {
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
      "subtitle": "Lease not renewed",
      "detail": "The owning server crashes or is cut off. Clients keep their unconfirmed input.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "claim",
      "title": "Claim",
      "subtitle": "PostgreSQL, epoch + 1",
      "detail": "After the lease expires, another server takes the race with a conditional update.",
      "kind": "gate",
      "icon": "database"
    },
    {
      "id": "seal",
      "title": "Seal",
      "subtitle": "Redis takes epoch",
      "detail": "The new owner writes its epoch to Redis before reading, so the old owner can no longer append.",
      "kind": "gate",
      "icon": "layers"
    },
    {
      "id": "replay",
      "title": "Replay",
      "subtitle": "Read the stream",
      "detail": "Replaying the race stream restores positions, errors, freezes and credited times.",
      "kind": "core",
      "icon": "refresh"
    },
    {
      "id": "resume",
      "title": "Reconnect",
      "subtitle": "Resend the rest",
      "detail": "Clients reconnect, are timed again and resend everything after the last sequence number.",
      "kind": "service",
      "icon": "send"
    },
    {
      "id": "fence",
      "title": "Fence",
      "subtitle": "Old owner refused",
      "detail": "A returning old owner carries an old epoch, so Redis and PostgreSQL both reject it.",
      "kind": "risk",
      "icon": "approve"
    }
  ],
  "edges": [
    {
      "from": "lost",
      "to": "claim",
      "via": [
        "r",
        "l"
      ],
      "label": "expired"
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
      "via": [
        "sl",
        "rt"
      ],
      "label": "meanwhile",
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
