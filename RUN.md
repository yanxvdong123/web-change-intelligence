# Web Change Intelligence — How to Run

## Quick Start

```bash
cd projects/web-change-intelligence
npm install
npm start
```

Server runs at **http://localhost:3000**

## Environment Variables

Copy `.env.example` to `.env` and customize if needed:

```bash
cp .env.example .env
```

Key variables:
- `XCRAWL_API_KEY` — your XCrawl API key (pre-configured with demo key)
- `SMTP_USER` / `SMTP_PASS` — Gmail credentials for email alerts
- `PORT` — server port (default 3000)
- `BASE_URL` — XCrawl API base URL (defaults to production server)

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Health check |
| `POST` | `/api/urls` | Add URL to monitor `{ url, name?, checkInterval? }` |
| `GET` | `/api/urls` | List all monitored URLs |
| `DELETE` | `/api/urls/:id` | Remove a URL |
| `POST` | `/api/scan` | Trigger scan for a URL `{ urlId }` |
| `POST` | `/api/cron-scan` | Scan all URLs (for external cron) |
| `GET` | `/api/changes` | List all recent changes |
| `GET` | `/api/changes/:urlId` | Changes for a specific URL |

## Example Usage

```bash
# Add a URL
curl -X POST http://localhost:3000/api/urls \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com","name":"Example Site"}'

# Trigger a scan
curl -X POST http://localhost:3000/api/scan \
  -H "Content-Type: application/json" \
  -d '{"urlId":1}'

# List changes
curl http://localhost:3000/api/changes

# Delete a URL
curl -X DELETE http://localhost:3000/api/urls/1
```

## How It Works

1. **Add URLs** via `POST /api/urls`
2. **Scan** with `POST /api/scan` — fetches page via XCrawl API, stores a SHA-256 hash snapshot
3. **Detect changes** — next scan compares new hash to latest snapshot; if different, records a change with a diff summary
4. **Email alert** — sent automatically when a change is detected

## Periodic Scanning

The server runs a built-in periodic scanner (every 15 minutes by default). It checks all monitored URLs and sends email alerts for any detected changes.

For external cron control, call `POST /api/cron-scan` from a scheduling service.

## Files

```
projects/web-change-intelligence/
├── server.js         # Express server + sql.js + Nodemailer
├── index.html        # Dashboard UI
├── styles.css        # Dashboard styles
├── data.db           # SQLite DB (auto-created on first run)
├── package.json
├── Railway.toml
├── .env.example
├── .env (your local config)
├── .gitignore
└── RUN.md (this file)
```

## Tech Stack

- **Express** — API server
- **sql.js** — pure JavaScript SQLite (no native compilation needed)
- **XCrawl API** — web scraping via `https://xcrawl-api-server-production.up.railway.app`
- **Nodemailer** — Gmail SMTP for alerts
- **crypto** — SHA-256 content hashing for change detection