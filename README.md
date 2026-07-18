# Model Notes & Ratings

A SillyTavern extension: rate and annotate individual AI responses, tag
models, and see per-model averages + live OpenRouter input/output pricing
in one dashboard.

## Install

1. Copy this whole folder into:
   `SillyTavern/data/<your-user-handle>/extensions/model-notes-ratings/`
   (or `SillyTavern/public/scripts/extensions/third-party/model-notes-ratings/`
   if you want it available to all profiles on this install — same folder
   structure works in both places).
2. Reload SillyTavern. Open the Extensions panel and confirm "Model Notes &
   Ratings" shows up and is enabled.
3. You should see a small ★ appear in the button row under any AI message,
   and a "Model Notes & Ratings" entry in the wand/extensions menu (top bar).

## How it works

- **Rating a message**: click the ★ on any bot response. It reads the model
  that generated that message, lets you set 1–5 stars and a free-text note,
  and saves it.
- **Model detection**: this reads `message.extra.model`, which is what ST
  stores for Chat Completion generations (OpenRouter included). If a message
  has no stored model (very old messages, or a future ST version that
  renamed the field), the popup falls back to whatever model is currently
  selected in your connection panel and flags this with a warning banner —
  you can just edit the model name in the popup before saving.
  - **If model detection is silently wrong for you**: open the browser
    console, generate a message, then run
    `console.log(JSON.stringify(SillyTavern.getContext().chat.at(-1).extra))`
    and check what the model field is actually called in your ST version.
    Edit `MODEL_FIELD_CANDIDATES` at the top of `index.js` to match.
- **Dashboard**: open it from the wand menu. Models are sorted by average
  rating. Each card shows: average rating + count, input/output price per
  million tokens, tags (click the × on a pill to remove, type + Enter to
  add), and an expandable review list.
- **Pricing**: click "Refresh OpenRouter pricing" in the dashboard. This
  calls OpenRouter's public `/api/v1/models` endpoint directly from your
  browser (no key needed for this read-only list) and matches by model ID,
  splitting prompt vs. completion cost. Only models you've already rated
  get pricing pulled in — it doesn't fetch pricing for models you haven't
  used yet.
- **"Go to message"**: if the review is in your currently open chat, it
  scrolls to and highlights the message directly. SillyTavern doesn't have
  a URL-addressable per-message link, and reliably force-opening an
  arbitrary character's chat file from third-party extension code isn't
  something I could verify would work consistently across versions — so
  for messages in a *different* chat, it tells you which character/chat to
  open manually, then the button works once you're there.

## Data storage

Everything is stored in `extension_settings["model-notes-ratings"]`, which
lives in your normal ST `settings.json` for this profile — same place as
all your other extension settings, so it round-trips with your existing
settings backups/exports. No separate file, no server plugin needed.

## Known v1 limitations / things to sand down if they bug you

- Tags are per-model, not per-review.
- Rating uses a simple 1–5 star average; no weighting by recency.
- No CSV/JSON export button yet (the data's sitting in
  `extension_settings["model-notes-ratings"]` if you want to script one).
- No import matcher for self-hosted/local models — pricing refresh only
  works for models present in OpenRouter's catalog. You can hand-edit the
  `pricing.input` / `pricing.output` values directly in settings.json for
  anything else (a manual override field in the UI is a natural next step
  if you want it).
