# Quote Calculator

**Open the app:** https://app.horebtours.com/quotes.html

A web app for making travel quotes (SGD): a price list of tickets and transport, a day-by-day quote page laid out like the spreadsheet, PDF/PNG download, saved quotes, and a supplier report by travel date to check supplier invoices.

Everything is saved online in Supabase, so every agent in the company sees the same quotes, price list and report. Each agent logs in with their own **agent code** (like `AG01`) and password. Nobody can see or change anything without logging in.

**Mac app (Python, works offline):** the [`python_app`](python_app/) folder has a simpler first version of the app, written only in Python (4 code files). It runs on your own Mac without internet and syncs with the same database. See [python_app/GUIDE.md](python_app/GUIDE.md) to set it up and change it.

**Invoice app (rupees, with Razorpay):** https://app.horebtours.com/invoice/ makes invoices, takes payment online and keeps the history. It works on Android, iPhone and laptops, and can be added to the home screen. See "Invoice app" below.

---

## Part 1: One-time setup (do this once)

### 1. Switch off public sign-ups
This makes sure only the agents you add can ever log in.

1. Go to [supabase.com/dashboard](https://supabase.com/dashboard) and open the project **Horbe tours quoting system database**.
2. In the left menu click **Authentication**, then **Sign In / Providers** (on some screens it is under **Configuration**).
3. Turn **off** "Allow new users to sign up".
4. Click **Save**.

### 2. Add yourself as the first agent
Follow "Add an agent" below to create your own login, for example `AG01`.

### 3. Turn on the website (GitHub Pages)
1. Open [github.com/itsdream2ws/quote-calculator](https://github.com/itsdream2ws/quote-calculator).
2. Click **Settings** (the tab at the top of the repository, with the gear icon).
3. In the left menu, under "Code and automation", click **Pages**.
4. Under "Build and deployment", set **Source** to **Deploy from a branch**.
5. Under **Branch**, pick **main**, leave the folder as **/ (root)**, and click **Save**.
6. Wait a minute or two, then refresh the page. The address of the site shows at the top: https://app.horebtours.com/quotes.html (`index.html` only opens the invoice app)

Every change merged into `main` updates the website by itself within a few minutes.

---

## Part 2: Opening the app

The app is a website: **https://app.horebtours.com/quotes.html**

1. Open that address in Chrome, Edge, Safari or Firefox, on a computer or phone. Bookmark it.
2. Type your agent code and password, then click **Log in**. The browser remembers you until you click **Log out**.
3. The Supplier report is in the menu on the left.

You need an internet connection, because the quotes are stored online.

(Without the website, you can also open the two single files **Quote Calculator.html** and **Supplier Report.html**. Keep them in the same folder so the menu links work.)

### Bringing over quotes from the old version
The first time you log in on the computer where you used the old offline version, a yellow box offers to copy the old quotes and price list online. Click **Copy them now**. Nothing is deleted from that computer. You can also do this later from **Settings → Copy data from the old offline version**, or restore a backup file from **Settings → Restore from backup**.

---

## Part 3: Agents

An agent code is the first part of a hidden login email. Agent `AG02` logs in as `ag02@agents.local`. That address does not need to exist and never receives anything; it's only how Supabase stores the login.

### Add an agent
1. In Supabase, open the project, then click **Authentication** → **Users**.
2. Click **Add user** → **Create new user**.
3. **Email:** the agent code in small letters followed by `@agents.local`. For agent `AG02` type `ag02@agents.local`.
4. **Password:** make one up (at least 8 characters) and give it to the agent.
5. Tick **Auto Confirm User**.
6. Click **Create user**.

The agent can now log in with `AG02` and that password. They can change their password in the app under **Settings → Your account**.

### Remove an agent
1. **Authentication** → **Users**.
2. Click the three dots (⋯) at the end of their row → **Delete user**.

Their quotes stay in the company history. Quotes show which agent made them (the **Agent** column in Saved quotes).

### Someone forgot their password
Delete their user and add them again with the same agent code and a new password. Their old quotes are not affected.

---

## What's in the app
- **New quote:** choose **Normal** or **Group**, then client name, adults and children, quote date. Plan it day by day: type a ticket, transfer or guide code (or part of the name) and press Enter. Add breakfast, lunch or dinner (priced per adult and child) and one-off guides with the buttons under each day. Then add hotels, and on a Group quote any additional charges (pick a common one or type your own). Prices can be changed on each line. Totals and the profit / service charge update as you type. Saving checks every field first. Download as PDF or PNG, itemised or as a summary.
- **Saved quotes:** search by client, quote number or agent, filter by date, re-download, edit, copy as a new quote, delete.
- **Price list:** tickets with code, supplier, adult and child prices, valid-until date and a monthly confirm. Expired prices are blocked from quotes. Transfers with code, supplier and price. Guides with code, place or attraction, supplier and price. Each code belongs to one ticket, transfer or guide only.
- **Proforma invoice:** a general quote or proforma invoice for anything, not only travel. Upload your company logo once (it is saved online to your agent login, so it is there on any device), fill in your company and the client, write each line yourself with a quantity and unit price, add a discount and GST if needed, then save and download a PDF or PNG, itemised or without prices per line. The title can be changed to Quotation, Estimate or anything else. Saved invoices are listed under the form, with search, edit, copy and delete. They are kept apart from the travel quotes and are not on the supplier report.
- **On a phone:** every page works on a phone. The menu sits along the top, lists turn into cards, the quote and invoice pages show the total and a Save button at the bottom, and the preview shrinks the page to fit the screen.
- **Supplier report:** every ticket, transport, meal, guide and hotel line (and group additional charges that have a supplier) with a travel date in the chosen month or dates, grouped by supplier, with CSV download and print.
- **Settings:** business name and details on the quote, currency, default profit and how it shows to the client, footer, backups, your password.

The quote you are in the middle of typing is kept in your browser, so a refresh doesn't lose it. It goes online when you click **Save quote**.

You can also look at the data in Supabase: **Table Editor** shows `quotes`, `invoices`, `agent_profiles` (each agent's logo and letterhead), `tickets`, `transport_items` and `settings`. The `supplier_lines` view lists every saved line with its travel date.

---

## Invoice app

- **Emailing.** The `invoice-email` function sends the invoice from billing@horebtours.com with the PDF attached, and puts a copy in the mailbox's Sent folder. It needs the mailbox password as the Supabase secret `BILLING_EMAIL_PASSWORD`. Without it, the app uses your own email app instead. Only the invoice app's logins can send, up to 100 emails a day, and a double tap can't send twice.
- **Its own logins.** The invoice app is separate from the quote site. Its logins can't open quotes, prices or suppliers, and quote site logins can't open the invoice app. The admin login does everything here. The staff login can make, correct, view and email invoices, but can't open Settings, change bank details or fees, undo a paid mark, or cancel or delete invoices. The database enforces all of this. Logins are listed in the `invoice_users` table.
- **New invoice:** client, items, discount, save. The client's email is optional: without one, the invoice can only be downloaded, not emailed. Invoices are numbered by date, and each date starts at 713: INV-20261230-713, INV-20261230-714 (`FIRST_NUMBER` in `invoice/app.js`). The client sees the prices you type. **Add a discount** under an item takes an amount (₹) or a percentage off that item, shown under it on the invoice; the other discount box is for the whole invoice. **Add a note** puts a small line of your own under an item. The arrows move an item up or down.
- **Share** the payment link, send it on WhatsApp, or download a PDF or PNG. **Excel** downloads an .xlsx file with one sheet that prints like the PDF, with the same line breaks and pages (`invoice/excel-page.js` and `excel.js`; `measure` in `document.js` reads them from the PDF's layout). To add an item in Excel, click the + at the left beside the last item (up to 7 rows are folded there) and type; the totals follow. The client presses Pay and picks UPI, card, net banking or wallet in Razorpay's window.
- **Email invoice** writes the email and makes the PDF. On a phone it opens the share sheet with the PDF attached; on a laptop it downloads the PDF and opens a new email. You press send in your own mail app, so it goes from whichever mailbox you choose there.
- **How clients pay:** invoices ask for a bank transfer only, with the IFSC for clients in India and the SWIFT code for clients abroad. The Razorpay parts are hidden: set `cardPayments: true` in `config.js` to bring them back once Razorpay approves the account, then tick "Put the payment link on invoices" in Settings. The link is never sent in test mode.
- **Bank transfer details** are typed in Settings, stored behind the login, and shown on unpaid invoices only. Never put them in this repository.
- **Mark as paid** is for bank transfers, once the money is in the account. Both logins can do it. It asks for the amount received, and can email the client a confirmation with the invoice marked PAID. Only the admin login can undo it, and until then the invoice can't be changed. The `invoice_paid_log` table records who marked or undid it and when. The database enforces all of this. A client's transfer confirmation alone is not proof of payment.
- **Needs attention** lists invoices that are stuck: emailed with no reply for 3 days, a reply but not marked paid for 2 days, or an email that wasn't delivered. Writing to the client starts the wait again. It never emails anyone.
- **Reply** under a client's message answers it from the billing address, in the same email conversation. The staff login can do this too.
- **History** lists every saved invoice as Unpaid, Paid or Cancelled. Invoices are never deleted, and a paid invoice can't be changed.
- **GST** is only charged once a GSTIN is saved in Settings.

### The payment fee
Only applies with `cardPayments: true` in `config.js`.

Invoices show the prices as typed. Razorpay's **Customer Fee Bearer** (switched on by Razorpay Support for the whole account) adds its fee at checkout, so someone paying by bank transfer pays only the invoice amount. Until it is on, the fee comes out of the payment. The app marks an invoice paid from the payment's status, so a fee on top of the invoice amount doesn't matter.

An invoice can instead have the fee built in: tick "Build Razorpay's fee into the prices" and each price is raised to `price / (1 - fee x 1.18)`, rounded up to a whole rupee. Don't do both, or the client pays the fee twice.

The rates for each way of paying (`payment_methods`, and `quote()` in `fees.js`) are kept but not used. They are for Razorpay's Dynamic Convenience Fees, if Razorpay turns that on. A separate fee may not be added for UPI or debit cards in India (Finance Ministry UPI MDR FAQ, September 2026, question 34; RBI circular RBI/2017-18/105, paragraph 6), and the database refuses it.

### Where clients pay
Razorpay refuses live payments from a website that isn't registered on the account. Test payments aren't expected to be affected. The payment page can sit on a registered website: add a page there containing only this, then put that page's address in `payPageUrl` in `config.js`.

```html
<div id="horeb-pay"></div>
<script src="https://app.horebtours.com/config.js"></script>
<script type="module" src="https://app.horebtours.com/invoice/pay.js"></script>
```

### Connecting Razorpay
Add these under Supabase > **Edge Functions** > **Secrets**. Never put them in this repository or in a chat.

| Name | Where it comes from |
|---|---|
| `RAZORPAY_KEY_ID` | Razorpay Dashboard > Account & Settings > Websites & API keys |
| `RAZORPAY_KEY_SECRET` | Shown once, when the key is generated |
| `RAZORPAY_WEBHOOK_SECRET` | A long password you make up and also type into the Razorpay webhook |

Webhook address: `https://lhbxixvazowgiquiexzt.supabase.co/functions/v1/invoice-pay`, event `order.paid`. Use test keys (`rzp_test_`) first; the app shows "test mode" until live keys are added.

---

## For developers

Plain HTML, CSS and JavaScript with no build step and no server.

| File | What it does |
|---|---|
| `index.html` | Sends people who open the site to the invoice app |
| `quotes.html`, `app.js`, `styles.css` | The quote calculator |
| `report.html`, `supplier-report.js` | Supplier report (`supplier-report.js` is pure functions, tested by `tests/test-report.js`) |
| `invoice.js` | Proforma invoice page (letterhead, lines, totals, saved invoices, PDF/PNG) |
| `mobile.js` | Labels table cells so lists show as cards on phones |
| `cloud.js` | Login screen and all reading and writing to Supabase |
| `invoice/` | Invoice app (`index.html`, `app.js`, `document.js`) and the client's payment page (`pay.html`, `pay.js`) |
| `supabase/functions/invoice-pay/` | Payment server: `fees.js` (fee sums, also used by the pages), `handler.js` (rules), `index.ts` (Supabase and Razorpay) |
| `supabase/invoice-payments.sql` | Tables for payments and fees. Run after `schema.sql` (already applied) |
| `config.js` | Supabase project URL, publishable key and the agent email domain |
| `supabase/schema.sql` | Tables, row level security and the `supplier_lines` view (already applied to the live project) |
| `build.py` | Makes the two single-file pages |
| `vendor/` | jsPDF 2.5.1, html2canvas 1.4.1, supabase-js 2.119.0 (all MIT), the invoice font Arimo (OFL) as `invoice-*.ttf`, licences alongside |

- Hosting: GitHub Pages serves the repository root from `main` (`.nojekyll` turns off Jekyll processing). Login is email + password only, with no email links or redirects, so Supabase's Site URL setting doesn't matter.
- Run locally: open `quotes.html` directly, or serve the folder with any static server.
- Single files: `python3 build.py . dist` writes `dist/Quote Calculator.html` and `dist/Supplier Report.html` with everything inlined.
- Tests: `node tests/test-report.js` and `node tests/test-invoice-pay.mjs`.
- The publishable key in `config.js` is meant to be public. Security comes from row level security: every table only allows signed-in users whose login ends in `@agents.local`, and logged-out visitors have no table access at all. Public sign-ups must stay switched off in Supabase.
- Data shapes: see `DATA_FORMAT.md`.
