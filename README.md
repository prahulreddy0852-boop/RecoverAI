# RecoverAI

RecoverAI is an AI-powered Lost & Found platform that matches lost and found
reports using image features, descriptions, item attributes, dates, and
locations. Its workflow supports ownership verification, notifications, and
coordinated item recovery.

## Requirements

- Node.js 22.13 or newer

The app uses Node.js built-in modules and does not require third-party packages.

## Run locally

```powershell
npm start
```

Open [http://localhost:3000](http://localhost:3000).

Set `GEMINI_API_KEY` in your environment to enable the optional Gemini
integration. Without it, RecoverAI uses its local multimodal matching engine.

## Tests

```powershell
npm test
```

The SQLite database is created in `data/` and seeded with demo records on first
startup. Local database files are intentionally excluded from version control.

On Vercel, API requests are served by a Node.js function and SQLite uses the
function's temporary `/tmp` storage. That storage is not durable across cold
starts or separate function instances; use a managed database for production
data persistence.
