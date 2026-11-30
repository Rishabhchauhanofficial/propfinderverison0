---
name: nookdoor-browser-test
description: Walk through every nookdoor feature in the user's real Chrome with the Claude in Chrome extension, slowly enough to watch, and report pass/fail per check. Use when the user asks to test the site in the browser, run the browser test, check the features, or invokes /nookdoor-browser-test. Optional argument picks suites (e.g. "auth search admin"); no argument runs all.
---

# nookdoor browser test (Claude in Chrome)

You drive the user's own Chrome through the Claude in Chrome extension so they can watch every step.
The checks follow the nookdoor User Guide (`docs/nookdoor-user-guide.pdf`).

## 0. Before you start

1. Load the `anthropic-skills:chrome-browser` skill and follow it for loading the `mcp__claude-in-chrome__*`
   tools, opening a NEW tab and site permissions. If the extension isn't connected, stop and tell the user to
   install/enable Claude in Chrome and connect it, then rerun.
2. Check the servers are up:
   - `curl -s -o /dev/null -w "%{http_code}" http://localhost:5000/api/health` (any 200 is fine; if the route
     is missing, try `http://localhost:5000/api/properties?limit=1`)
   - `curl -s -o /dev/null -w "%{http_code}" http://localhost:5173/`
   If either is down, start them in the background from `E:\propfinder\propfinder`: `npm run dev` in `server`
   and in `client` (run_in_background), and wait until both answer.
3. Parse the argument: suite names from the list below, separated by spaces. No argument = all suites in order.
4. Tell the user in one line which suites will run and that they can watch the Chrome tab.

## Rules while testing

- Work in ONE new tab at http://localhost:5173. Never touch the user's other tabs.
- Go at a watchable pace: after each navigation, take a screenshot/read the page before acting, and say in one
  short chat line what you are checking ("Auth: logging in as agent").
- Use only the test accounts below. Never type real personal data, API keys or the contents of `server/.env`.
- The database is in-memory and reseeds on restart, but still only edit/delete things YOU created in this run.
- Never click real external share targets that post anything (WhatsApp/Facebook/X etc.). Check their links
  (href contains `utm_source=`) instead of opening them. Never use "More…" (native share).
- AI assistant: keep it to the listed prompts (Gemini free quota is small).
- If a check fails: take a screenshot, read the browser console (`read_console_messages`, errors only), note
  the URL and what you saw vs expected, then continue with the next check. Don't fix code during the run.
- Logout between accounts (account menu > Logout), and confirm the header shows Login/Register again.
- If the GIF recording tool is available and the user asked for a recording, record each suite.

## Test accounts (password `Passw0rd!`)

| Email | Role |
|---|---|
| admin@propfinder.in | Admin |
| agent@propfinder.in | Agent |
| builder@propfinder.in | Builder |
| demo@propfinder.in | Buyer |

## Suites

### header
1. Home `/` loads; logo shows "nookdoor"; clicking logo returns to `/`.
2. Hover/click each menu: For Buyers, For Tenants, For Sellers, Services, News & Guide; each opens, Esc closes.
3. Click one link from each menu; page loads without the error page.
4. Signed out: Login and Register visible. "Post Property FREE" sends you to sign in.
5. Resize to phone width (390px) if the tools allow; ☰ opens the drawer; no sideways scroll.

### auth
1. `/register`: register a new buyer `test+<timestamp>@example.com`, name "Browser Test", password `Test1234a`.
   Expect: signed in, name in header.
2. Weak password (`short`) shows the rule (8+ chars, a letter and a number).
3. Logout via account menu. Header shows Login/Register.
4. `/login` email + password with demo@propfinder.in. Expect: signed in.
5. Wrong password shows an error, not a crash.
6. Logout. Login by mobile OTP with a made-up number `9876500001`: request code, read the code shown on screen,
   enter it. Expect: signed in. Logout.
7. `/forgot-password` with demo@propfinder.in: reset link shown on screen (test mode). Open it; the
   "Choose a new password" page loads. Do NOT submit (keeps the demo password).
8. Login redirect: signed out, open a property, click "Sign in to contact", log in → back on that property.

### home
1. Search card tabs Buy / Rent / Commercial / New projects / Plots switch.
2. Type "Delhi", Search → results page.
3. Newly-added row: ‹ › arrows move; a card opens its property.
4. Footer links render; one city link works.

### search
1. `/buy`: List/Map toggle works (map shows pins).
2. Apply filters: a BHK, a budget, "RERA verified". Chips appear; × removes one; Clear all removes all.
3. Sort by price changes order.
4. Next/Previous paging (if more than one page).
5. Signed in as demo: ♥ on a card adds to shortlist; ⇄ on two cards adds to compare.
6. ☆ Save search saves (signed in).
7. Landing pages: `/property-for-sale-in-delhi` and `/sell-property-in-delhi` load with an H1.

### property
1. Open a property. Title, price, gallery ‹ › and full-screen photo (Esc closes).
2. Signed out: only 2 photos + sign-in note; contact panel shows "Sign in to contact".
3. As demo: Enquire (budget + message) → success message. Site visit (pick a date) → success.
   Show phone number reveals a number.
4. "See price analysis" scrolls to the intelligence report; Personalise toggles change scores.
5. EMI calculator present on a for-sale listing; "Check loan eligibility" opens `/home-loans`.
6. Reviews: Write a review (all ratings + text) → appears or shows pending. Report listing opens a form
   (cancel it, don't submit).

### saved-compare-profile
1. As demo, `/saved`: Shortlist has the hearted home; Saved searches has the search; Recently viewed lists
   pages; Enquiries & visits shows the enquiry and visit.
2. `/compare`: the two homes side by side; Remove takes one off. URL shape `/compare/<a>-vs-<b>` works.
3. `/profile`: change City, save, reload → kept. Toggle a notification setting, save. Don't change password.

### post (as agent)
1. Logout; login agent@propfinder.in. "Post Property FREE".
2. Fill 5 steps: Basics (title "Browser test flat", 2 BHK, sale), try "✨ Draft with AI" (ok if it falls back),
   Price & area, Location (city Delhi, a locality, drag pin or search), Photos (skip uploads unless a sample
   image exists in the repo; note it), RERA (leave blank or "Not applicable").
3. Save draft works; Back/Next keep values. Publish. Expect a success screen listing the pages it appears on.

### dashboard (as agent)
1. `/dashboard` Listings: the new listing shows. Pause → status Paused; Publish → Active.
2. Edit → change price → save → new price shows.
3. Leads tab: the demo enquiry is there (it was on an agent listing only if you picked one; otherwise check any
   lead). Set a status and a follow-up date; Mark done.
4. Site visits tab: Confirm a visit if one is pending.
5. Performance tab loads numbers.
6. 360° Tour on the test listing opens the editor (`/dashboard/properties/:id/tour`); "← My listings" goes
   back. Upload only if a panorama sample exists.
7. Delete the test listing ("Browser test flat") with Confirm.
8. As builder (logout, login builder@propfinder.in): Projects tab visible and opens.

### assistant
1. "Ask AI" bottom-right opens the panel; starters show.
2. Ask, one at a time, waiting for each answer:
   - "2 BHK in Noida under 1 crore" → property cards
   - "EMI for 50 lakh at 8.5% for 20 years" → an EMI figure (about ₹43,391)
   - "can I buy farm land?" → an answer about agricultural land rules, no external links
   - "how do I add a 360 tour?" → steps in nookdoor
3. Reload the page: panel still open and the conversation is still there.
4. No reply contains an external http link. "New conversation" clears it.

### tools
1. `/home-loans`: enter income → eligible loan shows.
2. `/home-loans/emi-calculator`: change sliders → EMI updates; "Show year-by-year repayment" opens the table.
3. `/property-value-calculator`: pick Delhi + a locality → estimate or "not enough comparables" message.
4. `/rent-receipt-generator`: fill fields → receipts render (don't print).

### admin (as admin)
1. Logout; login admin@propfinder.in. Account menu has "Admin console" → `/admin`.
2. Click every tab: Overview, SEO & AI, RERA queue, Reviews, Reports, Listings, Users, AI jobs, Integrations,
   Search analytics, Audit log, Support inbox. Each loads without the error page.
3. Listings: search box filters; "Possible duplicates" and "Reported" filters apply. Share on a row opens the
   panel with a caption and 7 networks; check the WhatsApp link contains `utm_source=whatsapp`; "Copy link"
   shows "Link copied." Close with Esc.
4. Pause a listing with reason "browser test" → Reinstate it. Mark checked → Uncheck.
5. Reviews: switch chips; publish the review the demo wrote (if pending).
6. SEO & AI: the AI visibility checklist renders; Keyword research with "buy property in delhi" → ideas table
   (or a clear "connect DataForSEO" message); Rank tracker panel renders; Connections shows Google/DataForSEO.
   Do NOT run AI visibility checks (uses quota) unless the user asked.
7. Users: search "demo" finds the demo user. Don't suspend anyone.
8. Audit log shows the pause/reinstate you just did.
9. Logout.

## Report

End with one table, one row per check: Suite · Check · Result (Pass / Fail / Skipped) · Note (what you saw,
URL, console error). Then a short list of failures with the screenshot description and the likely file
(e.g. `client/src/pages/SearchPage.jsx`) so they can be fixed next. Don't change code unless the user asks.
