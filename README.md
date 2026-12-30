# T-Tracker

A modern, fully client-side **Trading Journal & Performance Analytics** platform.

Built with HTML, CSS, and Vanilla JavaScript. No backend required. All data is stored in your browser via `localStorage`.

## Features

- **Dashboard** — Net P&L, win rate, profit factor, equity curve, and more
- **Trade Journal** — Full trade entry with auto-calculated P&L and Risk:Reward
- **Trade History** — Searchable, filterable, sortable table with CSV import/export
- **Analytics** — Deeper performance insights, behavior analysis, charts
- **Trading Calendar** — Visual daily P&L with click-to-view trades
- **Multiple Accounts** — Switch between trading accounts
- **Risk Management** — Position size calculator, R:R calculator, risk settings
- **Goals** — Track progress with customizable trading goals
- **Trading Review** — Daily/weekly/monthly discipline reviews
- **Settings** — Dark/light theme, currency, backup & restore (JSON)

## Live Demo (GitHub Pages)

After you push this repo and enable GitHub Pages, your site will be available at:

```
https://YOUR_USERNAME.github.io/REPO_NAME/
```

## How to Deploy on GitHub Pages (Free, No Domain Needed)

1. Create a new repository on GitHub (e.g. `t-tracker` or `trading-journal`).
2. Upload all files in this folder (`index.html`, `style.css`, `script.js`, `README.md`) to the root of the repository.
3. Go to **Settings → Pages**.
4. Under **Source**, select **Deploy from a branch**.
5. Choose branch `main` (or `master`) and folder `/ (root)`.
6. Click **Save**.
7. Wait 1–2 minutes. Your site will be live at:
   `https://YOUR_USERNAME.github.io/REPO_NAME/`

### Alternative: Upload via GitHub Web UI

- Go to your new empty repo → **Add file → Upload files**
- Drag and drop `index.html`, `style.css`, `script.js`, and `README.md`
- Commit the changes
- Then enable Pages as described above

## Local Use

Just open `index.html` in any modern browser. No server required.

## Tech Stack

- HTML5 + CSS3
- Vanilla JavaScript
- [Chart.js](https://www.chartjs.org/) (charts)
- [Lucide Icons](https://lucide.dev/) (icons)
- Browser `localStorage` for persistence

## Data

All trades, accounts, goals, and settings stay in your browser.  
Use **Settings → Backup (JSON)** to export your data, and **Restore** to import it on another device.

## License

MIT — free to use and modify.
