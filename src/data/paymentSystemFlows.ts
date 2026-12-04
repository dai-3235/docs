import type { FlowDefinition } from './workflows';

export const paymentPlatformFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "merchant",
      "title": "Merchant",
      "subtitle": "Server or checkout",
      "detail": "Sends a payment with a card token and an idempotency key. Retries with the same key.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "api",
      "title": "Payment API",
      "subtitle": "Stateless service",
      "detail": "Checks identity and limits, runs the payment state machine and calls the processor. No database transaction stays open during that call.",
      "kind": "gate",
      "icon": "shield"
    },
    {
      "id": "redis",
      "title": "Redis",
      "subtitle": "Rate limits only",
      "detail": "Counts requests per merchant. It holds no money state, so losing it cannot lose or double a payment.",
      "kind": "service",
      "icon": "gauge"
    },
    {
      "id": "processor",
      "title": "External processor",
      "subtitle": "Approves, holds, captures",
      "detail": "The outside service. It can be slow, fail or answer after we gave up. Its settlement report says what really happened.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "db",
      "title": "PostgreSQL",
      "subtitle": "Payments, ledger, outbox",
      "detail": "The source of truth, sharded by merchant. A payment change, its ledger entries and its outgoing event commit together.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "resolver",
      "title": "Resolver",
      "subtitle": "Settles unknown outcomes",
      "detail": "Picks up payments stuck in pending or unknown and asks the processor what happened.",
      "kind": "core",
      "icon": "refresh"
    },
    {
      "id": "recon",
      "title": "Reconciliation",
      "subtitle": "Report against ledger",
      "detail": "Matches the processor's settlement report with the ledger and raises every difference.",
      "kind": "core",
      "icon": "table"
    },
    {
      "id": "kafka",
      "title": "Kafka",
      "subtitle": "Events and capture chunks",
      "detail": "Fed from the outbox. Spreads capture chunks across workers and carries payment events.",
      "kind": "service",
      "icon": "layers"
    },
    {
      "id": "webhooks",
      "title": "Webhook sender",
      "subtitle": "Tells merchants",
      "detail": "Delivers signed events at least once, with retries. Merchants ignore an event id they already saw.",
      "kind": "service",
      "icon": "send"
    },
    {
      "id": "workers",
      "title": "Capture workers",
      "subtitle": "Daily batch",
      "detail": "Submit chunks of held payments to the processor and record each result.",
      "kind": "core",
      "icon": "bot"
    }
  ],
  "edges": [
    {
      "from": "merchant",
      "to": "api",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "api",
      "to": "redis",
      "via": [
        "sl",
        "rt"
      ],
      "tallVia": [
        "r",
        "tb"
      ]
    },
    {
      "from": "api",
      "to": "processor",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "api",
      "to": "db",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "db",
      "to": "resolver",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "db",
      "to": "recon",
      "via": [
        "sl",
        "rt"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "db",
      "to": "kafka",
      "label": "outbox",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "kafka",
      "to": "webhooks",
      "via": [
        "sl",
        "rt"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "kafka",
      "to": "workers",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "resolver",
      "to": "processor",
      "via": [
        "r",
        "rt"
      ],
      "tallVia": [
        "r",
        "rt"
      ]
    },
    {
      "from": "workers",
      "to": "processor",
      "via": [
        "r",
        "rt"
      ],
      "tallVia": [
        "r",
        "rt"
      ]
    }
  ],
  "wide": {
    "merchant": {
      "x": 255,
      "y": 0
    },
    "api": {
      "x": 255,
      "y": 120
    },
    "redis": {
      "x": 0,
      "y": 120
    },
    "processor": {
      "x": 510,
      "y": 120
    },
    "db": {
      "x": 255,
      "y": 240
    },
    "resolver": {
      "x": 510,
      "y": 240
    },
    "recon": {
      "x": 0,
      "y": 240
    },
    "kafka": {
      "x": 255,
      "y": 360
    },
    "webhooks": {
      "x": 0,
      "y": 360
    },
    "workers": {
      "x": 510,
      "y": 360
    }
  },
  "tall": {
    "merchant": {
      "x": 0,
      "y": 0
    },
    "redis": {
      "x": 270,
      "y": 0
    },
    "api": {
      "x": 0,
      "y": 100
    },
    "processor": {
      "x": 270,
      "y": 100
    },
    "db": {
      "x": 0,
      "y": 200
    },
    "resolver": {
      "x": 270,
      "y": 200
    },
    "kafka": {
      "x": 0,
      "y": 300
    },
    "recon": {
      "x": 270,
      "y": 300
    },
    "webhooks": {
      "x": 0,
      "y": 400
    },
    "workers": {
      "x": 270,
      "y": 400
    }
  }
};

export const paymentAuthorizeFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "request",
      "title": "1. Request",
      "subtitle": "Token and key",
      "detail": "POST /v1/payments with an amount, currency, card token and idempotency key.",
      "kind": "human",
      "icon": "phone"
    },
    {
      "id": "save",
      "title": "2. Save pending",
      "subtitle": "Commit first",
      "detail": "One transaction stores the idempotency key, the request hash and a pending payment. A duplicate key stops here and returns the existing payment.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "call",
      "title": "3. Call processor",
      "subtitle": "Our payment id as reference",
      "detail": "The call happens outside any database transaction, with a deadline. The reference lets the processor drop duplicates and lets us look the payment up.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "record",
      "title": "4. Record result",
      "subtitle": "State, ledger, outbox",
      "detail": "One transaction moves pending to authorized or declined, writes the hold entries and queues the event.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "publish",
      "title": "5. Publish",
      "subtitle": "Outbox to Kafka",
      "detail": "A relay publishes committed events. A crash can repeat an event but cannot lose it.",
      "kind": "service",
      "icon": "layers"
    },
    {
      "id": "respond",
      "title": "6. Respond",
      "subtitle": "Authorized or declined",
      "detail": "The merchant gets the result. If the response is lost, the retry returns the same payment.",
      "kind": "human",
      "icon": "send"
    }
  ],
  "edges": [
    {
      "from": "request",
      "to": "save"
    },
    {
      "from": "save",
      "to": "call"
    },
    {
      "from": "call",
      "to": "record",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "record",
      "to": "publish",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "publish",
      "to": "respond",
      "via": [
        "sl",
        "rt"
      ]
    }
  ],
  "wide": {
    "request": {
      "x": 0,
      "y": 0
    },
    "save": {
      "x": 255,
      "y": 0
    },
    "call": {
      "x": 510,
      "y": 0
    },
    "record": {
      "x": 510,
      "y": 120
    },
    "publish": {
      "x": 255,
      "y": 120
    },
    "respond": {
      "x": 0,
      "y": 120
    }
  },
  "tall": {
    "request": {
      "x": 0,
      "y": 0
    },
    "save": {
      "x": 0,
      "y": 100
    },
    "call": {
      "x": 0,
      "y": 200
    },
    "record": {
      "x": 0,
      "y": 300
    },
    "publish": {
      "x": 0,
      "y": 400
    },
    "respond": {
      "x": 0,
      "y": 500
    }
  }
};

export const paymentStateFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "pending",
      "title": "pending",
      "subtitle": "Saved, not answered",
      "detail": "The payment is stored and the processor has not answered yet.",
      "kind": "gate",
      "icon": "gauge"
    },
    {
      "id": "declined",
      "title": "declined",
      "subtitle": "Final",
      "detail": "The processor said no. Nothing is held.",
      "kind": "risk",
      "icon": "shield"
    },
    {
      "id": "unknown",
      "title": "unknown",
      "subtitle": "Answer lost",
      "detail": "We sent the request and do not know the result. Only the resolver or reconciliation moves it on.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "failed",
      "title": "failed",
      "subtitle": "Reversed, final",
      "detail": "No approval could be confirmed, so a reversal was sent and confirmed.",
      "kind": "risk",
      "icon": "shield"
    },
    {
      "id": "authorized",
      "title": "authorized",
      "subtitle": "Money held",
      "detail": "The processor approved. The amount is held on the card until capture, void or expiry.",
      "kind": "core",
      "icon": "approve"
    },
    {
      "id": "voiding",
      "title": "voiding",
      "subtitle": "Awaiting confirmation",
      "detail": "A void was sent to the processor and is not confirmed yet.",
      "kind": "gate",
      "icon": "gauge"
    },
    {
      "id": "voided",
      "title": "voided",
      "subtitle": "Hold released",
      "detail": "The merchant cancelled before capture.",
      "kind": "service",
      "icon": "refresh"
    },
    {
      "id": "capturing",
      "title": "capturing",
      "subtitle": "In a batch chunk",
      "detail": "Claimed by the daily batch. A void can no longer win.",
      "kind": "core",
      "icon": "layers"
    },
    {
      "id": "expired",
      "title": "expired",
      "subtitle": "Hold lapsed",
      "detail": "The hold ran out before capture. The pending ledger entries are reversed.",
      "kind": "risk",
      "icon": "gauge"
    },
    {
      "id": "captured",
      "title": "captured",
      "subtitle": "Money moved",
      "detail": "The processor confirmed the capture and the ledger shows what the merchant is owed.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "capturefailed",
      "title": "capture_failed",
      "subtitle": "Needs attention",
      "detail": "The processor refused the capture. The hold entries are reversed and the merchant is told.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "refunded",
      "title": "refunded",
      "subtitle": "Full or part",
      "detail": "One or more refunds. Their total never exceeds the captured amount.",
      "kind": "service",
      "icon": "send"
    }
  ],
  "edges": [
    {
      "from": "pending",
      "to": "declined",
      "via": [
        "sl",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "pending",
      "to": "unknown",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "unknown",
      "to": "declined",
      "via": [
        "sl",
        "l"
      ],
      "tallVia": [
        "r",
        "tb"
      ]
    },
    {
      "from": "unknown",
      "to": "failed",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "pending",
      "to": "authorized",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "sl",
        "l"
      ]
    },
    {
      "from": "unknown",
      "to": "authorized",
      "via": [
        "r",
        "tb"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "authorized",
      "to": "voiding",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "voiding",
      "to": "voided",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "authorized",
      "to": "capturing",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "authorized",
      "to": "expired",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "capturing",
      "to": "captured",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "capturing",
      "to": "capturefailed",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "captured",
      "to": "refunded",
      "via": [
        "b",
        "t"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    }
  ],
  "wide": {
    "pending": {
      "x": 0,
      "y": 120
    },
    "declined": {
      "x": 0,
      "y": 0
    },
    "unknown": {
      "x": 0,
      "y": 240
    },
    "failed": {
      "x": 0,
      "y": 360
    },
    "authorized": {
      "x": 240,
      "y": 120
    },
    "voiding": {
      "x": 480,
      "y": 0
    },
    "voided": {
      "x": 750,
      "y": 0
    },
    "capturing": {
      "x": 480,
      "y": 120
    },
    "expired": {
      "x": 480,
      "y": 240
    },
    "captured": {
      "x": 750,
      "y": 120
    },
    "refunded": {
      "x": 750,
      "y": 240
    },
    "capturefailed": {
      "x": 750,
      "y": 360
    }
  },
  "tall": {
    "pending": {
      "x": 0,
      "y": 0
    },
    "declined": {
      "x": 270,
      "y": 0
    },
    "unknown": {
      "x": 0,
      "y": 100
    },
    "failed": {
      "x": 270,
      "y": 100
    },
    "authorized": {
      "x": 0,
      "y": 200
    },
    "voiding": {
      "x": 270,
      "y": 200
    },
    "capturing": {
      "x": 0,
      "y": 300
    },
    "voided": {
      "x": 270,
      "y": 300
    },
    "captured": {
      "x": 0,
      "y": 400
    },
    "expired": {
      "x": 270,
      "y": 400
    },
    "refunded": {
      "x": 0,
      "y": 500
    },
    "capturefailed": {
      "x": 270,
      "y": 500
    }
  }
};

export const paymentUnknownFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "timeout",
      "title": "No answer",
      "subtitle": "Timeout or crash",
      "detail": "The processor may have approved. Treating this as a decline could leave money held; sending a new authorization could hold it twice.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "mark",
      "title": "Mark unknown",
      "subtitle": "Tell the merchant",
      "detail": "The API returns 202. The merchant waits for a webhook or reads the payment.",
      "kind": "gate",
      "icon": "gauge"
    },
    {
      "id": "lookup",
      "title": "Look it up",
      "subtitle": "Same reference",
      "detail": "The resolver asks the processor about our reference, with growing delays.",
      "kind": "core",
      "icon": "refresh"
    },
    {
      "id": "approved",
      "title": "Approved",
      "subtitle": "Becomes authorized",
      "detail": "Write the hold entries and send the event, exactly as in the normal path.",
      "kind": "store",
      "icon": "approve"
    },
    {
      "id": "declinedanswer",
      "title": "Declined",
      "subtitle": "Becomes declined",
      "detail": "Record the decline and send the event.",
      "kind": "service",
      "icon": "shield"
    },
    {
      "id": "reverse",
      "title": "No record",
      "subtitle": "Reverse, then fail",
      "detail": "After the processor's longest processing time, send a reversal for the reference. Mark failed only once it is confirmed.",
      "kind": "risk",
      "icon": "refresh"
    }
  ],
  "edges": [
    {
      "from": "timeout",
      "to": "mark",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "mark",
      "to": "lookup",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    },
    {
      "from": "lookup",
      "to": "approved",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "lookup",
      "to": "declinedanswer",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "r",
        "l"
      ]
    },
    {
      "from": "lookup",
      "to": "reverse",
      "via": [
        "r",
        "l"
      ],
      "tallVia": [
        "b",
        "t"
      ]
    }
  ],
  "wide": {
    "timeout": {
      "x": 0,
      "y": 120
    },
    "mark": {
      "x": 240,
      "y": 120
    },
    "lookup": {
      "x": 480,
      "y": 120
    },
    "approved": {
      "x": 735,
      "y": 0
    },
    "declinedanswer": {
      "x": 735,
      "y": 120
    },
    "reverse": {
      "x": 735,
      "y": 240
    }
  },
  "tall": {
    "timeout": {
      "x": 0,
      "y": 0
    },
    "mark": {
      "x": 0,
      "y": 100
    },
    "lookup": {
      "x": 0,
      "y": 200
    },
    "approved": {
      "x": 270,
      "y": 200
    },
    "declinedanswer": {
      "x": 270,
      "y": 300
    },
    "reverse": {
      "x": 0,
      "y": 320
    }
  }
};

export const paymentBatchFlow: FlowDefinition = {
  "nodes": [
    {
      "id": "cutoff",
      "title": "1. Cut off",
      "subtitle": "One run per day and shard",
      "detail": "At the cut-off, every shard starts its run. A unique run record stops a second copy.",
      "kind": "gate",
      "icon": "gauge"
    },
    {
      "id": "claim",
      "title": "2. Claim chunks",
      "subtitle": "authorized to capturing",
      "detail": "Held payments closest to expiry go first, in chunks. A payment can belong to only one active chunk.",
      "kind": "store",
      "icon": "database"
    },
    {
      "id": "queue",
      "title": "3. Queue chunks",
      "subtitle": "Outbox to Kafka",
      "detail": "Each chunk becomes one message. Any worker can take it, and take it again.",
      "kind": "service",
      "icon": "layers"
    },
    {
      "id": "submit",
      "title": "4. Submit",
      "subtitle": "Chunk id as reference",
      "detail": "The worker sends the chunk to the processor. After a timeout it asks for the chunk's status before sending again.",
      "kind": "risk",
      "icon": "radio"
    },
    {
      "id": "apply",
      "title": "5. Apply results",
      "subtitle": "Per payment, once",
      "detail": "A result applies only to a payment still capturing, so a repeat changes nothing.",
      "kind": "core",
      "icon": "approve"
    },
    {
      "id": "close",
      "title": "6. Close the run",
      "subtitle": "Counts and amounts",
      "detail": "Claimed must equal captured plus failed plus still open, in count and in amount.",
      "kind": "core",
      "icon": "table"
    },
    {
      "id": "reconcile",
      "title": "7. Reconcile",
      "subtitle": "Settlement report",
      "detail": "Compare the processor's report with the ledger. Fix differences with new entries.",
      "kind": "store",
      "icon": "database"
    }
  ],
  "edges": [
    {
      "from": "cutoff",
      "to": "claim"
    },
    {
      "from": "claim",
      "to": "queue"
    },
    {
      "from": "queue",
      "to": "submit"
    },
    {
      "from": "submit",
      "to": "apply",
      "via": [
        "b",
        "t"
      ]
    },
    {
      "from": "apply",
      "to": "close",
      "via": [
        "sl",
        "rt"
      ]
    },
    {
      "from": "close",
      "to": "reconcile",
      "via": [
        "sl",
        "rt"
      ]
    }
  ],
  "wide": {
    "cutoff": {
      "x": 0,
      "y": 0
    },
    "claim": {
      "x": 255,
      "y": 0
    },
    "queue": {
      "x": 510,
      "y": 0
    },
    "submit": {
      "x": 765,
      "y": 0
    },
    "apply": {
      "x": 765,
      "y": 120
    },
    "close": {
      "x": 510,
      "y": 120
    },
    "reconcile": {
      "x": 255,
      "y": 120
    }
  },
  "tall": {
    "cutoff": {
      "x": 0,
      "y": 0
    },
    "claim": {
      "x": 0,
      "y": 100
    },
    "queue": {
      "x": 0,
      "y": 200
    },
    "submit": {
      "x": 0,
      "y": 300
    },
    "apply": {
      "x": 0,
      "y": 400
    },
    "close": {
      "x": 0,
      "y": 500
    },
    "reconcile": {
      "x": 0,
      "y": 600
    }
  }
};
