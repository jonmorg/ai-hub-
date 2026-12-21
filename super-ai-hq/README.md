# Super AI HQ

Ask several AI models the same question, watch them criticize each other, and get one final answer. Made for iPhone, works on any screen, and uses only free models.

**Setting it up from an iPhone? Follow [SETUP-IPHONE.md](SETUP-IPHONE.md).**

## What it does

| Mode | What happens | Requests for 3 models |
| --- | --- | --- |
| Ask | One model answers | 1 |
| Compare | Every model answers, side by side | 3 |
| Combine | Every model answers, then one final answer is written | 4 |
| Debate | Models answer, criticize each other, then one final answer is written | 7 |

- The final answer has fixed sections for disagreements, unsupported claims and what is still uncertain.
- **Research** adds one request: a model plans the search, then the app fetches real pages. Citations that don't match a fetched page are marked in red.
- Chats and saved answers can be searched, backed up and restored.
- The Usage screen shows requests, failures, tokens and what is left of the free allowances.
- If a model is busy, retired, cut off or out of free allowance, its card says so. You can retry it or pick another.

## Which models are really connected

The six departments are jobs, not brands. A department says **Connected** only when a model from that family is really doing the job. Otherwise another free model stands in, under its own name.

| Department | Job | Free model available (checked 20 December 2026) |
| --- | --- | --- |
| GPT | Strategy | Yes: gpt-oss, OpenAI's open-weight model. It is not ChatGPT. |
| Qwen | Specialist | Yes: Qwen 3.8 27B |
| Gemini | Research | Yes, with a free Google AI Studio key |
| Claude | Coding | No free access, so a stand-in does this job |
| Grok | Trends | No free access, so a stand-in does this job |
| DeepSeek | Reasoning | No free model right now, so a stand-in does this job |

## Connections

| Connection | Needed? | Setting | Free allowance |
| --- | --- | --- | --- |
| Access code | **Yes** | `ACCESS_CODE` | None needed. At least 12 characters; it keeps strangers from using your allowance |
| Cloudflare AI | Built in | No key | 10,000 units a day. A 3-model debate used about 1,000 in testing |
| OpenRouter | Recommended | `OPENROUTER_API_KEY` | About 50 requests a day, more models |
| Google Gemini | Optional | `GEMINI_API_KEY` | Set by Google and shown in AI Studio |
| Tavily web search | Optional | `TAVILY_API_KEY` | 1,000 searches a month |
| Wikipedia | Built in | No key | Background facts, not news |

### How it stays at $0

- **OpenRouter:** only models whose every price is zero are listed, only `:free` models can be called, and each request sets a maximum price of $0.
- **Gemini and Cloudflare:** only models on a fixed free list can be called.
- **Cloudflare plan:** on the Workers **Free** plan, requests stop at the daily limit. On the **Paid** plan Cloudflare bills past it, so set `WORKERS_AI = "off"` in `wrangler.toml` and deploy again.
- **Google:** leave billing off on the Google project that owns the key.

The app can't buy, post, email or trade anything. It only sends text to models and reads search results.

## Deploying

The app runs as one Cloudflare Worker named `super-ai-hq`: Cloudflare serves the files in `public/` directly, and only `/api` requests run code. From a computer, in this folder:

```bash
npm run deploy      # signs in to Cloudflare the first time
```

Then add `ACCESS_CODE` as a secret in the dashboard (Workers & Pages → super-ai-hq → Settings → Variables and Secrets). Secrets stay in place when you deploy again.

**Deploy on every push (optional):** in the Worker, open Settings → Build → Connect, choose this repository and set:

| Setting | Value |
| --- | --- |
| Branch | `main` |
| Build command | leave empty |
| Deploy command | `npx wrangler deploy` |
| Root directory | `super-ai-hq` |

## Privacy

- Keys stay on the server and are never sent to the browser or stored in this repository.
- Chats are stored only on your device. There is no database.
- Questions go to the companies running the models, and **free models may keep or train on what you send**. Don't enter passwords, client data or anything confidential.

## Running and testing on a computer

Needs Node 22 or newer.

```bash
cp .dev.vars.example .dev.vars   # then set ACCESS_CODE
npm run dev                      # http://localhost:8788
npm test                         # unit tests, nothing to install

cd tests/e2e
npm install
npm test                         # browser tests; uses your installed Chrome
```

`npm run dev` asks you to sign in to Cloudflare, and Cloudflare AI requests made there count toward your daily allowance. The tests use fake providers and cost nothing. On GitHub, the iPhone tests run in WebKit, Safari's engine.

## How it is built

No framework, no build step and no runtime dependencies.

```
public/       The app: plain HTML, CSS and JavaScript
  js/orchestrator.js   The workflow: search, answers, critiques, final answer
  js/prompts.js        Every instruction the models receive
server/       Sign-in, model providers, departments, search; worker.js is the entry point
tests/        unit/ (Node) and e2e/ (browser)
```

The browser runs the debate and sends one request per model. The server only adds the key and passes the reply through, which keeps it inside the free plan's processing limit.

**To add a provider**, copy a file in `server/providers/`, keep the same functions (`isConfigured`, `connect`, `usage`, `chat`), and add it to the list in `server/providers/index.js`. Models that stream in OpenAI's format need no other change.

## Known limits

- Keep the app open while models answer. iPhone pauses web apps in the background, which cuts answers off. The app marks them and offers Retry.
- It reads text only: no file or image uploads yet.
- Without a Tavily key, research covers Wikipedia only, so it can't answer questions about the news.
- Free model lists change often. If Cloudflare retires one, update the list in `server/providers/workers-ai.js`.
