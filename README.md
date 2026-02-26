# UoH Alumni Web Scraper Dashboard

## Overview
This project is a full-stack scraping and monitoring application for the University of Hyderabad alumni portal.
It automates authenticated data extraction from `https://alumni.uohyd.ac.in/members` and presents results in a live web dashboard.

The scraper is built for long-running batch extraction and supports real-time persistence and visualization as records are collected.

## Key Capabilities
- Authenticated scraping using Puppeteer (`.env` credentials or UI-provided credentials).
- Traversal across class/year groups and branch/degree groups.
- Extraction of:
  - `name`
  - `branch`
  - `passedOutYear`
  - `degree`
  - `location`
- Incremental writes to `ScrapedData.json` while scraping is in progress.
- Live table updates in the dashboard as new records are persisted.
- Progress/status telemetry (`classes`, `branches`, logs, totals).
- Automatic startup scrape when credentials are present in `.env`.
- Port fallback support (if `3000` is occupied, server retries on `3001`).

## Tech Stack
- Node.js
- Express.js
- Puppeteer
- HTML/CSS/Vanilla JavaScript dashboard
- JSON-based storage

## Project Structure
```text
.
|-- index.html          # Dashboard UI
|-- script.js           # Express server + scraper logic
|-- ScrapedData.json    # Persisted scraped dataset
|-- package.json
`-- package-lock.json
```

## Prerequisites
- Node.js 18+ (recommended: latest LTS)
- npm
- Internet access to `alumni.uohyd.ac.in`

## Installation
```bash
npm install
```

## Configuration
Create a `.env` file in the project root:

```bash
ALUMNI_EMAIL=your_email@example.com
ALUMNI_PASSWORD=your_password
PORT=3000
# Optional: CHROME_PATH=C:\Path\To\chrome.exe
```

Supported credential keys:
- Preferred: `ALUMNI_EMAIL`, `ALUMNI_PASSWORD`
- Backward-compatible fallback: `EMAIL`, `PASSWORD`

## Running the Application
```bash
npm start
```

Server behavior:
- Starts on `PORT` (default `3000`)
- If that port is busy, retries once on `PORT + 1`
- If credentials are available in `.env`, startup scrape runs automatically

Dashboard:
- Open `http://localhost:3000` (or fallback port shown in terminal logs)
- Click **Scrape Data** for manual runs

## Live Data Flow
During scraping:
1. New records are appended in memory.
2. Snapshots are written incrementally to `ScrapedData.json`.
3. `/status` updates `dataVersion`.
4. Frontend detects version changes and refreshes table data immediately.

This ensures rows appear in the UI as soon as they are scraped and persisted.

## API Endpoints
- `GET /status`
  - Returns runtime state (`running`, progress counters, logs, `dataVersion`, etc.)
- `GET /data`
  - Returns current contents of `ScrapedData.json`
- `POST /scrape`
  - Starts a scrape job
  - Optional request body:
    ```json
    {
      "email": "override@example.com",
      "password": "overridePassword"
    }
    ```

## Output Schema
`ScrapedData.json` is an array of objects:

```json
[
  {
    "name": "Full Name",
    "branch": "Department/Branch",
    "passedOutYear": "2024",
    "degree": "Degree Name",
    "location": "City, Country"
  }
]
```

## Troubleshooting
### `EADDRINUSE: address already in use`
- Another process already uses the configured port.
- The app retries on next port automatically.
- Or free the port manually and restart.

### `Class list not found`
- Authentication may not have completed or portal DOM changed.
- Review generated debug artifacts (if present):
  - `debug_class_list_not_found.png`
  - `debug_class_list_not_found.html`

### Missing credentials
- Ensure `.env` contains valid credentials or provide them in UI fields before scraping.

## Operational Notes
- Scraping is network and site-structure dependent; selectors may require maintenance over time.
- Keep dependencies updated for compatibility and security.
- Avoid committing sensitive credentials.

## Compliance and Responsible Use
This project should be used only where you are authorized to access and process the target data.
Ensure compliance with institutional policy, applicable laws, and website terms of service.
