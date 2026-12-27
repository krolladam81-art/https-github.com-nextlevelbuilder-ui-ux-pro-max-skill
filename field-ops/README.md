# Vermont Junk field ops

Runs a job from the phone call to the final payment. Quo handles calls and texts, Square handles money, Google Calendar shows the schedule.

1. A call or text comes in on Quo. The tool drafts a job: name, phone, address, what needs to go, date and time. Anything hard to hear is marked.
2. You check it and tap **Send booking text**.
3. The customer confirms the address, agrees to the terms, and pays the deposit by card or Venmo. They can't reach the card payment until they agree.
4. Once the terms and deposit are both in, the job is booked, goes on the calendar, and the customer gets a text.
5. On site, you price the job and they sign for it. Extra work needs their OK (a signature, or a text reply of APPROVE), then goes on the bill by itself.
6. **Work is done** makes the bill, takes off the deposit, and texts a Square invoice. Venmo, Zelle, cash and check payments are recorded in Square too.

Nothing is texted to a customer until you tap a button, except the booking confirmation, two deposit reminders (9 AM to 7 PM), and payment receipts.

## Try it

A practice copy with made-up customers. It can't text anyone or move money.

```bash
npm install
npm run demo
```

Open http://localhost:8888, password `demo`. Run the tests with `npm test`.

## Going live

Host it on Netlify with `field-ops` as the base directory. Put these in the site's environment variables, never in this repository. Each connection works on its own, and the office screen lists whatever is still missing.

| Setting | What it is |
|---|---|
| `SITE_URL` | The site's address, such as `https://book.example.com`, with no slash at the end |
| `OFFICE_PASSWORD` | What you type to open the office screen. Make it long |
| `SESSION_SECRET` | Any long random text |
| `SQUARE_TOKEN`, `SQUARE_LOCATION_ID` | From the Square Developer Console |
| `SQUARE_WEBHOOK_KEY` | Signature key of the Square webhook below |
| `QUO_API_KEY`, `QUO_PHONE_ID` | From Quo's API settings, and the ID of the main line |
| `QUO_WEBHOOK_SECRET` | Signing secret of the Quo webhook below |
| `GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `GOOGLE_CALENDAR_ID` | A Google service account, with the calendar shared to it ("Make changes to events") |
| `READER_API_KEY`, `READER_MODEL` | The Claude API key and model that read call transcripts |

Webhooks to create:

- **Square**: `SITE_URL/api/square-hook`, event `payment.updated`
- **Quo**: `SITE_URL/hooks/quo`, events `call.transcript.completed`, `call.missed`, `message.received`

`SQUARE_BASE` can be set to `https://connect.squareupsandbox.com` to test with Square's sandbox.

### Before the first real customer

- [ ] An attorney has approved `lib/terms.mjs`
- [ ] A full run in Square's sandbox, then one real job with your own phone and a small deposit
- [ ] A real Quo call has drafted a job. The Quo connection was written from published material and has not been tried against a live account

## Where things are

| Path | What it does |
|---|---|
| `lib/jobs.mjs` | The rules: every step a job goes through |
| `lib/terms.mjs` | Terms of Service and the deposit rule. Any edit gets a new version, and each customer's agreement records the version they saw |
| `lib/app.mjs` | Sign-in, web addresses, webhook checks |
| `lib/quo.mjs`, `lib/square.mjs`, `lib/calendar.mjs`, `lib/extract.mjs` | One file per outside service |
| `public/` | Office screen, customer page, terms page |
| `test/fakes.mjs` | Stand-ins for Quo, Square and Google, used by the tests and the practice copy |
