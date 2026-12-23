# Sample system report

This is an example of a system map and risk report for a Laravel app. **The shop app in it is invented and has faults put there on purpose. It is not a client's system.** It is based on an app written out in [test/php-pack.test.ts](../test/php-pack.test.ts). The changed copy described here is not in this repository, so the file names and line numbers will not match that test.

## Summary

**Fix the order pages first: anyone can see every buyer's email address and mark any order paid, and an unpaid order is deleted within five minutes.**

Eleven risks are listed below. The mapping tool flagged three of them. The other eight were found by reading the code.

## How the system connects

The app's own route files define 17 routes and name 8 tables. There are 6 jobs, commands, listeners and mails. A small second program, `tool`, calls `api.acme.io`. The picture shows the main paths behind the risks. Red marks the two worst.

```mermaid
flowchart LR
  A[Orders page] --> B["/orders routes<br/>Risk 1: no login check"]
  B --> T1[(orders)]
  B --> J[SendReceipt job] --> M[Receipt email]
  S1[Every 5 minutes] --> C["orders:expire<br/>Risk 2: deletes unpaid orders"] --> T1
  E[Event pages] --> ER["/events routes"] --> T2[(events, event_tickets)]
  ER --> G[geo.acme.io]
  CI[Check-in request] --> CR["check-in route<br/>no ticket named"] --> T2
  CR --> L[CountScan listener] --> T3[(scan_totals)]
  S2[Daily at 02:30] --> P[PruneCarts job] --> T4[(carts)]
  classDef worst stroke:#d1242f,stroke-width:3px;
  class B,C worst;
```

## Risks, most serious first

| # | What goes wrong | Where | Found by |
| --- | --- | --- | --- |
| 1 | Anyone can list every order, with buyers' email addresses, and mark any order paid. There is no login check. | `web/routes/web.php:17`, `OrderController.php:12` and `:25` | Reading |
| 2 | Every unpaid order is deleted on the next five-minute run, however new. The same command is also scheduled weekly. | `ExpireOrders.php:14`, `bootstrap/app.php:25`, `routes/console.php:8`–`9` | Reading |
| 3 | Check-in never asks which ticket. Each request uses up the first unused one, and any signed-in user can send it for any event. It crashes when none is left. | `routes/api.php:6`, `CheckInController.php:11`–`13`, `Door.php:15` | Reading |
| 4 | Placing an order saves it, then asks for a page that does not exist. A buyer may order again. | `OrderController.php:17`–`20` | lay |
| 5 | Anyone can place any number of orders under any email address, and the app sends a receipt to it. | `web/routes/web.php:17`, `OrderController.php:17`–`18` | Reading |
| 6 | Anyone who opens an event page is sent every ticket row for that event, with every column. This includes events hidden from the list. | `EventController.php:18`–`22` | Reading |
| 7 | Creating an event fails: the `Event` model does not allow fields to be filled this way. | `EventController.php:27`, `Event.php` | Reading |
| 8 | Any signed-in user can open the sales report. Nothing checks for an admin. | `routes/modules/reports.php:6`–`10` | Reading |
| 9 | If the location service cannot be reached, or takes more than five seconds, the page for a single event fails. | `Geo.php:11` | Reading |
| 10 | Two routes and two route names lead nowhere: `/gone`, `/ghost`, the redirect in `/old`, and an unused call to `events.missing` in the event page's code. | `web.php:19`, `:20`, `:22`, `Show.jsx:7` | lay |
| 11 | Two secrets are named in the code but listed in no settings file: `WEBHOOK_SECRET` (in a method nothing calls) and `API_TOKEN` (read, then never sent). | `Geo.php:16`, `tool/run.php:4` | lay |

## Fix list, in order

1. **Require login for the order list** and show people only their own orders. Never let a buyer mark an order paid: set it after a confirmed payment, or let only an admin do it. Medium.
2. **Expire only old unpaid orders**, for example after 24 hours, and schedule the command once. Small.
3. **Check in one named ticket** in a single database step, let only the event's organisers do it, and answer clearly when the ticket is used or unknown. Medium.
4. **Return a page that exists** after an order is placed. Small.
5. **Check the email address and limit how often orders can be placed.** Small.
6. **Send the event page only what it shows** about tickets, and apply the same hidden-event rule as the list. Small.
7. **Require login to create an event**, check the input and name the fields that may be filled. Small.
8. **Require an admin** for the sales report. Small.
9. **Show the event page without the location** when the service fails. Small.
10. **Remove or repair the dead routes and route names.** Small.
11. **List the two secrets** in the settings example, then send the token and remove the unused method, or drop both. Small.

These are rough estimates for a developer who knows Laravel. Small is up to half a day. Medium is one to two days.

## How this was checked

The code was mapped with [lay](https://github.com/ShadowsKeep/lay) and its PHP pack, then read.

- lay flagged eight items: three errors, four warnings and one note (a setting the app's own code never reads; Laravel itself does).
- One file, `web/app/Broken.php`, has syntax errors, so only part of it was read.
- The app was not run, and no tests were run.
- The files hold no database schema or server setup, so neither was checked. Timed and queued jobs assume the server runs Laravel's scheduler and a queue worker.
- Stripe is listed as a package, but the app's own code does not call it. Routes added by installed packages were not checked.

This is not a security audit or a penetration test.
