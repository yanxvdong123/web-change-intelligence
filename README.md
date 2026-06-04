# Web Change Intelligence

Monitor competitor web pages and detect module-level changes — with email alerts.

## Quick Start

```bash
cd projects/web-change-intelligence
npm install
node server.js
```

The API server starts on **port 3000**.

## Configuration

Copy `.env.example` to `.env` and customize if needed:

```bash
cp .env.example .env
```

Key variables:
- `XCRAWL_API_KEY` — your XCrawl API key (pre-configured for demo)
- `SMTP_USER` / `SMTP_PASS` — Gmail credentials for email alerts
- `PORT` — server port (default 3000)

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
  -d '{"url":"https://example.com","name":"Example"}'

# Trigger a scan
curl -X POST http://localhost:3000/api/scan \
  -H "Content-Type: application/json" \
  -d '{"urlId":1}'

# List changes
curl http://localhost:3000/api/changes
```

## How It Works

1. **Add URLs** via `POST /api/urls`
2. **Scan** with `POST /api/scan` — fetches page via XCrawl API, stores a SHA-256 hash snapshot
3. **Detect changes** — next scan compares new hash to latest snapshot; if different, records a change with a diff summary
4. **Email alert** — sent automatically when a change is detected

## Periodic Scanning

The server runs a built-in periodic scanner (every 15 minutes by default). It checks all monitored URLs and sends email alerts for any detected changes.

For external cron control, call `POST /api/cron-scan` from a scheduling service.

## Tech Stack

- **Express** — API server
- **sql.js** — pure JavaScript SQLite (no native compilation)
- **XCrawl API** — web scraping via `https://xcrawl-api-server-production.up.railway.app`
- **Nodemailer** — Gmail SMTP for alerts
- **crypto** — SHA-256 content hashing for change detection