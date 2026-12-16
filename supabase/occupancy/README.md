# Authoritative public availability

The portal displays a date as bookable only when both the Core occupancy API and
the dedicated Portal closures agree that it is open. The exact date is checked
again before the WhatsApp enquiry. The frontend never reads the Core project
directly. This is not a reservation write or a guarantee about a slot after the
customer has left for WhatsApp.

Core SQL has no trigger, table write or change to existing app_state grants or
policies. It reads the current confirmed Core snapshot and returns only unique
occupied Gregorian dates in the requested window. Overlapping automatic Portal
closures are conservative; manual and legacy closures remain in force, including
the current manual hold. Never delete a closure to force the case to pass.

## Controlled rollout, not yet performed

1. In an approved **isolated Core** project first, verify app_state and the Vault
   extension exist. Keep the adwaa_portal_occupancy_private schema outside
   PostgREST exposed schemas. Review and apply core-occupancy.sql to Core only.
   It lives outside automatic migration discovery on purpose. Create a random
   256-bit token represented as 64 lowercase hex characters. Use a secure secret
   entry mechanism to store the lowercase SHA-256 digest of the token's UTF-8
   string (not of its decoded bytes) in Core Vault under
   adwaa_portal_occupancy_token_sha256_v1. Never post the token to Git, chat or logs.
2. In the corresponding **dedicated Portal** project configure the Portal-only
   edge function in customer-portal/supabase/functions/customer-portal-occupancy.
   It takes no user credentials or service role. Set OCCUPANCY_CORE_READER_TOKEN,
   OCCUPANCY_CORE_URL, OCCUPANCY_CORE_PUBLISHABLE_KEY, OCCUPANCY_PORTAL_URL and
   OCCUPANCY_ALLOWED_ORIGINS from approved values. The allowlist is a
   comma-separated list of exact HTTPS origins, without paths or trailing slashes;
   use only the approved booking hosts, never previews. The Portal URL must
   match the function's Supabase-injected SUPABASE_URL; the Core URL must be
   different. Enable with OCCUPANCY_ENABLED=true only after verifying the scoped
   read succeeds against the matching isolated Core. The public edge route must
   use function-specific verify_jwt=false (or the deployment flag
   --no-verify-jwt); the only permitted Core read remains token-checked. Do not
   change JWT verification or credentials for any other function.
3. Confirm in isolation that opening a month and rechecking one day hides a
   Core-only booking before any Portal copy exists, preserves manual closures,
   shows free neighboring days, and blocks requests when either source fails.
   Verify that bad credentials and missing/malformed Core state never become
   an empty success; check Supabase advisors and review both target projects.
4. **Obtain separate production approval.** Verify the approved Production Core
   and Portal identities, prepare the exact Portal function deployment and
   configure the secrets privately. Verify the Core-to-Edge read-only path and
   live known occupied/free dates before merging the web UI or enabling any
   production deployment; otherwise its intentional fail-closed behavior will
   temporarily block all online enquiries. Separately update or retire the
   standalone Pages deployment before claiming that all public entry points
   use authoritative availability. Do not release the existing manual hold
   without mutually verified availability and a separate operational decision.
5. After release, verify the official calendar by reopening it and checking
   known occupied/free dates. Never submit a duplicate real booking or send a
   WhatsApp message just for a test. If the app regresses, pause/disable the
   authoritative function to fail safely while diagnosing. Rolling back to the
   previous frontend removes the safety guard; do not do it before arranging
   verified administrative containment.

## API and tests

POST /functions/v1/customer-portal-occupancy with application/json body
{start_date,end_date} (inclusive ISO dates). The cap is 62 days per request,
from Riyadh today minus 62 days through Riyadh today plus 366 days. Successful
responses include the input bounds and occupied_dates (possibly an empty array
only after successful authoritative read). Responses are not cacheable. Source
failure is 503 rather than an empty result. No phone, name, booking ID, status,
amount, raw upstream error or token is returned.

Run tests/occupancy-edge.test.mjs with Node 24 or newer. The isolated SQL test
tests/occupancy-core-sql.test.mjs runs the actual SQL under PGlite 0.6.3 when
ADWAA_TEST_PGLITE_MODULE points to that installed module; the local Vault table
is only a fixture and does not validate a hosted Vault installation.
