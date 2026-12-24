# Beta test checklist (about 10 minutes)

Use a normal account, not the admin one, in a private window. Keep the admin account open in
your usual browser. The beta has to be on during the test, so do it at a quiet time: while it
is on, any signed-in account can open S&P 500 valuations.

**Before (admin)**
1. Open `/admin/status` and turn the public beta on. Confirm when it asks. It then says the beta is on.

**Sign in (normal account)**
2. Sign in, open Valuation, and accept the Terms if asked. The search page opens.

**An S&P 500 company**
3. Search for Coca-Cola (KO) and open it. A price, a price date and the methods appear.
4. The beta notice is on the page. Open the DCF, then the Management and Moat pages: the notice is there too.
5. Open Emerson (EMR), DCF. The inputs list "Left out as one-time" with links. One link opens an SEC filing.
6. Open EchoStar (ECHO), DCF. It says "We're still checking this company's number." and shows no value.

**A company outside the S&P 500**
7. Search for Rocket Lab (RKLB). The result says "Coming soon to the beta".
8. Type its address by hand (`/valuation?ticker=RKLB`). The page says "Coming soon to the beta" and shows no valuation.

**Report a problem**
9. On KO, press "Report a problem", write "test, please ignore" and send. You get a thank-you message.
10. As admin, open `/admin/status`. The report is under "Problem reports" with the right company and page.

**What a normal account must not see**
11. As the normal account, open `/admin/status`. It says the page doesn't exist.

**Turn it off**
12. As admin, turn the beta off.
13. As the normal account, refresh the KO page. The valuation is closed, and the rest of the site still works.
14. Check once more on `/admin/status` that the switch says off.

If a step fails, write down the step number, the company and the time, and turn the beta off.
