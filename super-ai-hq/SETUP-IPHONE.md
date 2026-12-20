# Set up Super AI HQ from your iPhone

You need a free Cloudflare account and the GitHub account that owns this repository. No payment card is needed for any step. If a page asks for one, stop: you are in the wrong place.

## Part 1: Put it online

1. **Merge the pull request** that added Super AI HQ, so the app is on the `main` branch.
2. In Safari, open **dash.cloudflare.com** and sign in. If the page is cramped, tap the page menu in the address bar and choose **Request Desktop Website**.
3. Go to **Workers & Pages** and tap **Create application**.
4. Look for the small **Pages** link near the bottom ("Looking to deploy Pages? Get started") and tap it. The main buttons create a Worker, which is not what you want.
5. Choose **Import an existing Git repository**, connect GitHub, and allow access to **ai-hub-** only.
6. Select **ai-hub-**, tap **Begin setup**, and fill in:

   | Field | Enter |
   | --- | --- |
   | Project name | `super-ai-hq` |
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | `exit 0` |
   | Build output directory | `public` |
   | Root directory (under Advanced) | `super-ai-hq` |

7. Tap **Save and Deploy** and wait for it to finish.

## Part 2: Add your access code

The app stays locked until you do this.

1. Make up a code of at least 12 characters, such as four random words. Save it in the Passwords app.
2. In your Cloudflare project, open **Settings → Variables and Secrets**.
3. Tap **Add**, choose the type **Secret**, name it `ACCESS_CODE`, and paste your code as the value. Save.
4. Open **Deployments**, tap the **⋯** menu on the latest one, and choose **Retry deployment**. New secrets only work after a redeploy.

## Part 3: Put it on your Home Screen

Do this **before** signing in. The Home Screen app keeps its own separate storage, so chats you start in Safari won't appear in it.

1. In Safari, open your address. It looks like `super-ai-hq.pages.dev`; the exact one is at the top of your Cloudflare project.
2. Tap **Share**, then **Add to Home Screen**.
3. Open **AI HQ** from the Home Screen and enter your access code.

It works now, with Cloudflare's free models and Wikipedia. Open **Team** to see who is connected.

## Part 4: Add more free models (optional)

Add each key the same way as the access code: a **Secret** in Cloudflare, then **Retry deployment**. Never paste a key into GitHub, a chat or the app itself.

| What you get | Where to get the key | Secret name |
| --- | --- | --- |
| More models, about 50 requests a day | openrouter.ai/keys | `OPENROUTER_API_KEY` |
| Real Gemini | aistudio.google.com/apikey | `GEMINI_API_KEY` |
| Web search, including news | app.tavily.com | `TAVILY_API_KEY` |

- **OpenRouter:** if models say they are blocked, open openrouter.ai/settings/privacy and allow free model endpoints. Don't add credit; the app never uses it.
- **Google:** don't turn on billing for that project.

## Check your Cloudflare plan

In Cloudflare, open **Workers & Pages → Plans**. If it says **Free**, requests simply stop at the daily limit. If you are on the **Paid** plan, going past the limit costs money, so change `WORKERS_AI = "on"` to `"off"` in `super-ai-hq/wrangler.toml`.

## If something goes wrong

| You see | Do this |
| --- | --- |
| "Almost ready" | `ACCESS_CODE` is missing or too short, or you haven't redeployed since adding it |
| "Server not found" | You opened the github.io copy. Use the `pages.dev` address |
| "Page not found" or an empty page from Cloudflare | Check that the root directory is `super-ai-hq` and the output directory is `public`, then redeploy |
| "This free model is busy" | Wait a minute and tap Retry, or pick another model in Team |
| "Today's free … used up" | It resets at midnight UTC. Use Ask or Compare to make it last |
| Answers cut off | The app was in the background. Keep it open while models answer, then tap Retry |
| Chats are gone | The app or Safari's data was deleted. Restore a backup from **Usage → Your data** |

Back up now and then: **Usage → Your data → Back up**, then save to Files.
