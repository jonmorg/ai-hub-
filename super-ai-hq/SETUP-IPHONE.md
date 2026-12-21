# Set up Super AI HQ from your iPhone

The app is already online as a Cloudflare Worker named **super-ai-hq**. What's left takes about five minutes. No payment card is needed for any step. If a page asks for one, stop: you are in the wrong place.

## 1. Add your access code

The app stays locked until you do this.

1. Make up a code of at least 12 characters, such as four random words. Save it in the Passwords app.
2. In Safari, open **dash.cloudflare.com** and sign in.
3. Open **Workers & Pages**, then **super-ai-hq**, then **Settings**.
4. Under **Variables and Secrets**, tap **Add**. Type `ACCESS_CODE` as the key and paste your code as the value. Tick **Secret**.
5. Tap **Deploy** (on some screens: **Add variable and deploy**).

## 2. Put it on your Home Screen

Do this **before** signing in. The Home Screen app keeps its own separate storage, so chats you start in Safari won't appear in it.

1. Open the app's address in Safari. It ends in `.workers.dev`; you'll find it under **Domains & Routes** in the Worker's Settings.
2. Tap **Share**, then **Add to Home Screen**.
3. Open **AI HQ** from the Home Screen and enter your access code.

It works now, with Cloudflare's free models and Wikipedia. Open **Team** to see who is connected.

## 3. Add more free models (optional)

Add each key the same way as the access code: a **Secret** in the Worker's Variables and Secrets. Never paste a key into GitHub, a chat or the app itself.

| What you get | Where to get the key | Secret name |
| --- | --- | --- |
| More models, about 50 requests a day | openrouter.ai/keys | `OPENROUTER_API_KEY` |
| Real Gemini | aistudio.google.com/apikey | `GEMINI_API_KEY` |
| Web search, including news | app.tavily.com | `TAVILY_API_KEY` |

- **OpenRouter:** if models say they are blocked, open openrouter.ai/settings/privacy and allow free model endpoints. Don't add credit; the app never uses it.
- **Google:** don't turn on billing for that project.

## Check your Cloudflare plan

In Cloudflare, open **Workers & Pages → Plans**. If it says **Free**, requests simply stop at the daily limit. If you are on the **Paid** plan, going past the limit costs money, so change `WORKERS_AI = "on"` to `"off"` in `super-ai-hq/wrangler.toml` and deploy again.

## Updates

Changes reach the app when they are deployed. To have every change on GitHub's `main` branch deploy by itself, follow "Deploy on every push" in [README.md](README.md#deploying). That step is easier on a computer.

## If something goes wrong

| You see | Do this |
| --- | --- |
| "Almost ready" | `ACCESS_CODE` is missing or shorter than 12 characters. Add it as in step 1 |
| "Server not found" | You opened the github.io copy. Use the `workers.dev` address |
| "This free model is busy" | Wait a minute and tap Retry, or pick another model in Team |
| "Today's free … used up" | It resets at midnight UTC. Use Ask or Compare to make it last |
| Answers cut off | The app was in the background. Keep it open while models answer, then tap Retry |
| Chats are gone | The app or Safari's data was deleted. Restore a backup from **Usage → Your data** |

Back up now and then: **Usage → Your data → Back up**, then save to Files.
