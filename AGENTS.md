<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## Project rules
- All app data is per-user (`user_id = auth.uid()` RLS on every table) so more users can be added later without schema changes.
- Signed-in pages live under `src/routes/_authenticated/` (client-only gate); data is read/written from the browser client with RLS, except AI analysis, which runs in a server function (`src/lib/ai.functions.ts`) so the AI key stays server-side.
- Photos and voice audio go in the private `job-media` bucket under `<user_id>/<job_id>/`, shown via signed URLs.
- New users get settings + default material categories from the `handle_new_user` trigger.
- Supplier/Bexio tables exist as structure only; no integration code until that phase.
- Customer invoices (`customer_invoices`) store their lines as a JSON snapshot so a sent PDF never changes; numbering/QR data live in `src/lib/customer-invoice.ts`, and shared amount rules live in `src/lib/money.ts` (pure, tested). The assigned customer is the invoice recipient; the job address is the site and is copied from the customer until it is changed manually. After a sent or confirmed offer, a confirmed report, or an issued invoice, customer and site stay locked, and the customer's name, address, phone and email stay locked, because those documents are rendered again from live job and customer data. The lock on customer master data is only a temporary measure until document versioning. New invoices store the recipient address in `billing_address`. Customer invoices and quotations each have one full query (`customerInvoicesQuery`, `quotationsQuery`); status checks reuse those caches instead of a second query key. A stored hourly rate of 0 is Kulanz; missing or invalid rates are not replaced by the settings default. New settings default to CHF 130/h; existing individual rates are never overwritten, and unloaded settings must not be saved as CHF 120 or another fallback. Negative hours, quantities and prices are rejected. Saving settings keeps a separately stored Regie rate.
- PDFs are rendered client-side with html2pdf.js; `html2canvas` is overridden to `html2canvas-pro` in package.json because Tailwind v4 oklch colours make plain html2canvas hang.
- PDF previews render the export bytes with lazily loaded browser-only PDF.js and its bundled worker, so pagination matches downloads; previewing must never allocate document numbers or write business data.
- Sending documents goes through `sendPdfByMail` (`src/lib/mail.ts`): native share with the PDF attached, else download + prefilled mailto, so a later mail provider can replace one function.

- Jobs have `job_type` (project|service); status steps per type live in `src/lib/app.ts` (`stepsFor`), legacy project statuses are mapped via `normalizeStatus` instead of rewriting rows.
- Project AI analysis stores proposals in `ai_suggestions` and marks captures analysed only after those proposals are saved. Offer labour, material, products, prices, answered questions and rubric texts stay until the owner accepts a proposal. In Grobkosten one click applies the stored analysis without a review step (`planAutoEstimate`, `src/lib/estimate-apply.ts`), because the rough estimate must stay quick: it writes only `source = estimate` working rows, replaces outdated ones only after a non-empty analysis, and keeps positions the owner decided by hand. Those rows are not offer, invoice or actual-time rows; historical `ai` and `manual` rows stay offer positions. The Offerte offers those findings for review and never copies guide prices. Answers to open questions stay text notes. Unchanged sources skip a new AI call.
- Never ignore `.env` in `.gitignore`: it holds only public connection values, and published builds lose the backend connection (blank screen) without it.
- Offerte, Ausführung and Rechnung share one rubric structure from `src/lib/rubrics.ts` (BKP 25 codes); rows store `rubric`, untagged rows are classified by text via `guessRubric`, so old data needs no backfill.
- Supplier catalogue search (Richner, ENGEL, Pestalozzi; Sanitas prepared) runs server-side in `src/lib/suppliers/catalog.server.ts` with pure, tested parsers in `catalog.ts`; a picked article is snapshotted as a `products` row so later shop price changes never alter a quote.
- Prüfhilfe (`JobHints`): free rule checks and AI-hint filtering are pure in `src/lib/job-hints.ts`; the AI review (`review.functions.ts` → `review.server.ts`) is read-only and its result is cached per device, so looking at a step never writes business data.
- Learning from finished jobs is computed, not stored: `src/lib/experience.ts` ranks comparable completed jobs with recorded actual hours and feeds them as facts into the Grobkosten analysis and the review; an AI hint citing own experience is dropped unless it references one of those jobs.
- New AI calls use `@lovable.dev/ai-gateway` (types in `src/generated/ai-gateway`); the older calls still go through `src/lib/ai/provider.ts`.
- Voice time capture for project and Regie is parsed locally in `src/lib/voice-time.ts`. Only explicit hour or minute units count as work time; quantities, article numbers and clock times do not. Recognised segments are shown for review and saved only after confirmation. Missing or ambiguous times are not replaced by 8 h, 1 h or another default, and spoken durations are not rounded to quarter hours. AI capture of actual project and Regie time may keep hours only when the same unambiguous duration is in the dictation or notes; Grobkosten may still estimate hours. Hourly rates still come from settings.
