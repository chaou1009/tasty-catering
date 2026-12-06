# Tasty Catering: standalone version

`standalone/index.html` is the same app as the Claude version, but it does not need a Claude account.

| | Claude version (artifact) | Standalone version |
|---|---|---|
| Where it runs | Claude's cloud | Any web host, or opened as a file |
| Data | Shared online database | This browser only (Export / Import backup to move it) |
| AI | Your Claude plan | Your own API key: OpenAI, Google Gemini or Anthropic, paid by usage |

## Move your data
1. In the Claude version: Settings → Backup → **Export backup** (a .json file).
2. In the standalone version: Settings → Backup → **Import backup**.

## Turn on AI
Settings → **AI settings** → choose a provider, paste your API key, press **Test connection**.
The key is kept in this browser only and is never put in the backup file.
Leave "Model" empty to use the default; type another model id if the provider renames its models.

## Put it online (free)
Any static host works. One easy way that keeps this repository private:
1. Sign in at Cloudflare → Workers & Pages → Create → Pages → connect to GitHub → choose `tasty-catering`.
2. Build command: none. Output directory: `standalone`.
3. Every push to `main` updates the site.

You can also just double-click `standalone/index.html` on a computer to use it offline (AI still needs internet).

## Updating
After changing the main app (`index.html`), rebuild the standalone file:

    python3 standalone/build.py
