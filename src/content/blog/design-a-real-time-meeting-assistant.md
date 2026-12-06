---
title: "Design a real-time meeting assistant"
description: "A 45 minute system design of a local meeting assistant: two-sided transcription, question spotting, grounded answers and a 3 second budget."
pubDate: 2026-12-06
kind: technical
tags: [system-design, speech, llm]
draft: false
protected: true
---

You are on a video call and someone asks you a question you half know the answer to. The facts are in your notes, but you can't search for them while everyone waits. This design is a desktop assistant for that moment. It listens to both sides of the call, notices the questions aimed at you, and shows a short answer, grounded in your own documents, that you can say out loud.

It runs on one Mac, for one person, with no server of its own. Speech stays on the machine, and only text goes to a language model. This post describes the design and the targets it is built against. It is not a report of measured results.

| Walkthrough | Minutes |
| --- | --- |
| 1. Requirements | 5 |
| 2. Architecture and data | 8 |
| 3. Workflows | 12 |
| 4. Algorithms | 8 |
| 5. API | 4 |
| 6. Scale and service targets | 5 |
| 7. Trade-offs and wrap up | 3 |

## 1. Requirements

**Functional**

1. Show live captions for both sides of any call app (Zoom, Meet, Teams), labelled "Me" and "Them".
2. Flag a line from the other side when it asks you something, requests something, or gives you an action item.
3. For each flagged line, stream a short answer you can read out, citing the documents it used.
4. Search a local folder of notes (`.md`, `.txt`, `.pdf`, `.docx`) for each answer, and re-index a file within a second of it changing.
5. Keep rolling notes: key points, decisions, action items and open questions.
6. Show the answers and notes in Chinese as well as English when asked.
7. Save the meeting as a Markdown file when it ends.

**Non-functional**

| Quality | Target | Why it matters |
| --- | --- | --- |
| Response feel | 3.0 s or less at p50, from the other side going quiet to the first word of the answer | Any longer and the pause in the conversation gets awkward |
| Privacy | Audio never leaves the machine; only text and up to five passages go to the model | Meetings and notes are private |
| Honesty | The answer never invents numbers, names or commitments; a gap is marked `[verify]` | A wrong number said with confidence is worse than none |
| Resilience | A failed model call costs one answer, never the meeting | The meeting goes on whatever breaks |
| Cost | Two model calls per flagged question, plus the notes every 45 s | Most lines are not questions, so most lines cost one cheap call |

**Out of scope:** telling individual speakers on the other side apart, recording audio, Windows and Linux, joining the call as a bot, and anything shared between users.

## 2. Architecture and data

```mermaid
flowchart LR
  subgraph Capture["Capture (local)"]
    T["Call audio<br/>via loopback device"] --> ST["Segmenter: Them"]
    M["Microphone"] --> SM["Segmenter: Me"]
  end
  ST --> W["Transcription worker<br/>Whisper on the GPU"]
  SM --> W
  W --> H["Hub<br/>meeting state, events"]
  H --> P["Pipeline<br/>detect, retrieve, answer"]
  P --> L["LLM adapter<br/>timeouts, retry, trace"]
  P --> R["Docs index<br/>BM25 + embeddings"]
  F["Notes folder"] --> R
  H --> N["Notes and translation<br/>background tasks"]
  N --> L
  H -- "WebSocket" --> UI["Floating window<br/>or browser"]
  H --> S["transcripts/<br/>meeting.md, trace.jsonl"]
```

The one idea to say out loud: **everything that touches audio is local, and the model only ever sees text and a handful of passages.**

Each part solves one problem:

- **Loopback device.** The call app plays the other side to the speakers, not to a microphone. A virtual audio device (BlackHole) gets a copy of that output, so the assistant can read it as an input without touching the call app.
- **Segmenter.** Whisper works on finished stretches of speech, so a small voice activity detector cuts each side's audio into utterances at a pause.
- **Transcription worker.** One worker, so the two sides never compete for the GPU at the same time.
- **Hub.** The single owner of meeting state. It stores utterances, questions and notes, and publishes every change as an event.
- **Pipeline.** Turns a line from the other side into a question and an answer.
- **LLM adapter.** One interface for Claude, OpenAI or Gemini, wrapped with timeouts, retry and a trace.
- **Docs index.** Hybrid search over the notes folder, cached on disk and updated when files change.
- **Window.** A native SwiftUI panel that floats over full-screen calls. Any browser can open the same view.

### Records

| Record | Key fields | Where it lives | Why there |
| --- | --- | --- | --- |
| Utterance | id, speaker (me/them), text, speech end time, transcribed time | Hub, in memory | Only needed during the meeting; saved to Markdown at the end |
| Question | id, utterance id, restated question, kind, status (open/dismissed), answer, sources, passages, stage timings | Hub, in memory | Same |
| Notes | the latest Markdown notes and their translation | Hub, in memory | Rewritten whole every 45 s |
| Chunk | file, heading path, text, one vector per sentence | `.audio-index/`, as JSON plus NumPy arrays | Restarts reuse the index and only re-read changed files |
| File fingerprint | path, modified time, size | Same | Decides what to re-index |
| Trace | purpose, model, outcome, seconds, time to first token, utterance and question ids | `transcripts/*.trace.jsonl` | Any answer can be followed back to the speech that caused it |
| Meeting | notes, questions, answers, latency summary, transcript | `transcripts/meeting-YYYYMMDD-HHMM.md` | The record the user keeps |

There is no database. A meeting is one process's memory, and when it ends it becomes one file.

## 3. Workflows

### 3.1 From speech to a caption

1. Each side's audio arrives in 30 ms frames, mixed down to mono and resampled to 16 kHz.
2. The segmenter marks a frame as speech when its loudness is well above the background noise. It starts an utterance on the first speech frame, keeping a short pre-roll so the first syllable isn't lost.
3. After 500 ms of silence, or 15 s of speech, it closes the utterance and records when the speech ended. Utterances shorter than 0.5 s are dropped.
4. The worker transcribes the utterance, drops known Whisper hallucinations ("thanks for watching" on silence), and hands the text to the hub.
5. The hub stores the line and sends it to every window, then to the pipeline.

If the microphone turns out to be the same device as the loopback, only the other side is captured and the app warns once. Otherwise every line of theirs would be captured twice.

### 3.2 From a question to an answer

```mermaid
sequenceDiagram
  participant H as Hub
  participant P as Pipeline
  participant F as Fast model
  participant D as Docs index
  participant S as Smart model
  participant W as Window
  H->>P: new line from Them
  P->>F: is this for me? (last 12 lines, open questions)
  F-->>P: {needs_answer, question, kind}
  P->>H: add question
  H-->>W: question card
  P->>D: question, and question + last 3 lines
  D-->>P: top 5 passages
  P->>S: stream answer (passages, last 30 lines)
  loop every token
    S-->>P: text
    P->>H: answer delta
    H-->>W: append to the card
  end
  P->>H: answer done, timings
```

- Only lines from the other side, at least four characters long, are checked. Your own lines are context, never questions.
- Detection runs one line at a time behind a lock. The fast model sees the questions already open, so a repeated question isn't flagged twice.
- The card appears as soon as the question is detected, before the answer, so the user has something to read at once.
- Retrieval failing is not fatal: the answer is written without documents and says what needs checking.

**Failure cases**

| What goes wrong | What happens |
| --- | --- |
| Detection call fails or times out | That line is skipped; the next line is checked as usual |
| Answer call fails before its first token | Retried, up to three attempts with backoff |
| Answer call fails after its first token | Not retried, so the answer is never duplicated; the card ends with an error note |
| The model goes quiet mid-stream | Treated as a failure after 20 s idle |
| A window can't keep up | Dropped after 2,000 unsent events; it reconnects and gets a fresh snapshot |
| The window or server restarts | The window reconnects with backoff from 0.5 s up to 8 s |
| Notes or translation fail | Logged; the supervisor keeps the task running for the next round |

### 3.3 Rolling notes and translation

Every 45 s, if there are new lines, the smart model gets the previous notes plus only the new lines, and returns the full notes again in four fixed sections, under 200 words. Sending only the new lines keeps each call small however long the meeting runs.

Translation is off until the user presses **中文**. Then a background task translates each finished answer and the latest notes with the fast model, and caches by text so nothing is translated twice. Captions and the saved meeting stay in the original language.

### 3.4 Indexing the notes folder

1. On start, scan the folder and fingerprint each file by modified time and size.
2. Load the cache for this folder and embedding model. Re-read only files whose fingerprint changed, and drop files that are gone.
3. Split each file by its headings into chunks of about 400 tokens. Each chunk keeps its heading path, such as `Q3 plan > Hiring`.
4. Embed each chunk and each of its sentences, and rebuild the BM25 index over all chunks.
5. Write the cache atomically, then run one warm-up search so the first real question isn't slow.
6. While the meeting runs, a file watcher reports changes, debounced by 0.5 s, and steps 1 to 5 run again for those files.

## 4. Algorithms

### Finding the end of a sentence

The idea: speech is louder than the room, and the room changes, so measure the room as you go.

- For each 30 ms frame, take its RMS loudness.
- While nobody is speaking, track the noise floor as a moving average of quiet frames.
- A frame is speech when it is louder than three times the noise floor, with a fixed minimum so a silent room doesn't make every click count as speech.
- An utterance ends after enough silent frames in a row.

This costs a few arithmetic operations per frame and needs no model. A neural voice activity detector would handle music and typing better, but adds a model and a dependency to a path that already meets its budget. The pause length is a trade-off: shorter pauses answer sooner but split slow speakers mid-sentence. Detection reads the last 12 lines, which covers a question split in two.

### One Whisper pass per utterance

Whisper decodes audio in 30 s windows, and the general transcribe call can run the encoder once to detect the language and again to decode. Utterances here are at most 15 s, so the transcriber pads each one to a single window and decodes it once, detecting the language from the same pass. It falls back to the full transcribe call when the result looks wrong: a repetition loop (high compression ratio), low confidence (low average log probability), or audio longer than one window.

The default language is English, which is faster and more accurate for English meetings. Mixed Chinese and English meetings set the language to auto, and each utterance is detected on its own.

### Is this line for me?

The fast model gets the user's name, the open questions, the last 12 lines and the latest line. It answers in a fixed JSON schema: whether the line needs an answer, a one-line English restatement, and its kind. The prompt lists what not to flag: small talk, rhetorical questions, questions the speaker answers themselves, and duplicates.

The restatement does two jobs. It turns "what about the other one?" into a question that can be searched, and it gives an English question when the line was in Chinese.

### Hybrid search over the notes

Keyword search finds exact names and numbers but misses paraphrases. Vector search finds meaning, including across Chinese and English, but blurs exact terms. The design runs both and fuses the rankings.

1. Build two queries: the question alone, and the question plus the last three lines of the conversation.
2. For each query, rank chunks by BM25 and rank them by embedding similarity. That gives four rankings.
3. BM25 tokenizes Latin text by words and Chinese text by overlapping two-character pairs, so it needs no Chinese word segmenter.
4. A chunk's vector score is its best match among the chunk itself and each of its sentences, so one precise sentence in a long chunk still counts.
5. Fuse the four rankings with reciprocal rank fusion: each chunk scores the sum of 1 / (60 + its rank) over the rankings it appears in.
6. Keep the top five.

Rank fusion needs no score calibration between BM25 and cosine similarity, and no training. The index is a brute-force scan of a matrix in memory, which is fine for a personal folder; section 6 says when to change it.

### Writing the answer

The smart model gets the five passages, each with its file and heading, the last 30 lines and the question. The rules: answer in English, one lead sentence and two or three bullets, under 60 words, only facts from the passages or the conversation, the source file after each fact, and `[verify]` for anything the passages don't support. Output is capped at 400 tokens and streamed.

## 5. API

The window and the server talk over one WebSocket on `127.0.0.1:8765`. The server only listens on the loopback interface.

**Server to window events**

| Event | Carries | When |
| --- | --- | --- |
| `snapshot` | all utterances, questions, notes and the translation setting | On connect, and on reconnect |
| `utterance` | one transcribed line | Each line |
| `question` | the whole question record | Detected, answer started, answer done, dismissed or translated |
| `answer_delta` | question id and new text | Each streamed token |
| `summary`, `summary_translation` | the full notes | Every 45 s when they change |
| `translation` | on or off | When any window toggles it |

**Window to server commands**

| Command | Input | Safe to repeat |
| --- | --- | --- |
| `dismiss` | question id | Yes: dismissing a dismissed question does nothing |
| `set_translation` | enabled true/false | Yes: it sets a state, it doesn't toggle |

Commands that are malformed or unknown are ignored.

**HTTP**

| Call | Returns |
| --- | --- |
| `GET /` | The browser view |
| `GET /health` | Status, uptime, connected windows, counts, background task health |
| `GET /export` | The meeting so far as Markdown |
| `GET /doc/{name}` | A source file from the notes folder, for the "open file" link; only paths inside that folder |

A full snapshot on every connect means the window holds no state that matters. It can crash, reconnect or open twice and still show the right meeting.

## 6. Scale and service targets

### Latency budget

The targets per stage, at p50, add up to the 3.0 s goal:

| Stage | Target |
| --- | --- |
| End of utterance (silence) | 0.5 s |
| Transcription | 0.6 s |
| Question detection (fast model) | 0.7 s |
| Retrieval | 0.2 s |
| First answer token (smart model) | 0.8 s |
| Rendering | 0.1 s |

Every flagged question records a timestamp at each stage boundary. At the end of a meeting the app prints p50 and p90 against the target, and each stage's p50 against its budget. Recorded audio can be replayed through the real capture path to compare settings on identical input.

### Scale on demand

The system serves one person, so "scale" means a slower model, a bigger folder or a new kind of meeting, not more users.

| Trigger | Next step | What it costs |
| --- | --- | --- |
| p50 over 3.0 s | Search in parallel with detection, using the raw line instead of the restated question | Extra local searches for lines that turn out not to be questions |
| Still over 3.0 s | Answer with the fast model | Weaker answers |
| Still over 3.0 s | One streamed call that detects and answers together | A harder prompt to evaluate; a call for every line |
| Transcription alone over budget | A smaller Whisper model | Accuracy on mixed-language speech |
| Notes folder too big to scan quickly | An approximate nearest-neighbour index on disk | A new dependency and slower writes |
| Need to know who on the other side spoke | Speaker diarization on the "Them" track | A second audio model competing for the GPU |
| A provider is slow or down | Switch with `--llm`; prompts re-checked with the evals | The prompts were tuned on one provider |

## 7. Trade-offs and wrap up

### Security and privacy

| Risk | What the design does | What stays open |
| --- | --- | --- |
| Meeting audio leaks | Transcribed on the machine, never stored or sent | The saved transcript is plain text on disk |
| Notes leak to the model | Only the top five passages for a flagged question are sent | Those passages do leave the machine |
| API keys leak | Looked up from the environment, then the macOS Keychain, then a provider sign-in; passed to the Keychain on stdin and shown only as the last four characters | `.env` wins if present, and it is a plain file |
| Another app on the machine reads the meeting | The server listens on loopback only | Any local process can still connect; there is no token |
| Recording without consent | Out of the design's hands | The user must get consent where the law requires it |

### Limits

- **Speakers.** Everyone on the other side is "Them". In a group call the model can't tell who asked.
- **Speakers, again.** On laptop speakers the microphone also hears the other side, and those lines are labelled as yours. Headphones are required.
- **Budget.** The cloud stages are budgets, not measured times. Transcription is the stage most at risk of going over.
- **Providers.** The prompts were tuned on Claude. The other providers are tested against fakes, not live.
- **Platform.** The loopback device, Keychain and window are macOS only.

### Checking that it works

- Unit tests run the whole pipeline with a fake model, fake transcriber and fake clock.
- A detection eval scores the fast model on labelled bilingual lines, with recall and precision targets.
- An answer check verifies English output, the length limit, `[verify]` on unsupported facts, no numbers that aren't in the sources, and correct citations.
- A retrieval eval checks that the expected passage is in the top five for questions in both languages, including questions in one language about documents in the other.
- A scripted demo plays a whole meeting through the real window with an offline mock model.

### What to do on Monday

1. Install the loopback device, route call audio to both headphones and the loopback, and run the scripted demo to see the full flow without a key.
2. Replay one recorded meeting with your real notes folder and read the latency report. Change one setting at a time, in the order of the scale table.
3. Write the ten questions you are most often asked into an eval file and run the answer check against your own folder before relying on it in a call.

## Sources

- [BlackHole: virtual audio loopback driver for macOS](https://github.com/ExistentialAudio/BlackHole)
- [Whisper: 30 second windows, language detection](https://github.com/openai/whisper)
- [MLX Whisper for Apple silicon](https://github.com/ml-explore/mlx-examples/tree/main/whisper)
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
- [BGE-M3: multilingual embeddings](https://huggingface.co/BAAI/bge-m3)
- [Reciprocal rank fusion (Cormack, Clarke and Büttcher, SIGIR 2009)](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf)
- [FastAPI WebSockets](https://fastapi.tiangolo.com/advanced/websockets/)
