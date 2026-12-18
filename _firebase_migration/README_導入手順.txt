Firebase Functions v2 API migration package
==============================================

Included:
- functions/index.js: Firebase Functions v2 handlers for all four API endpoints.
- firebase.json: Hosting rewrites for those endpoints.
- functions/.secret.local.example: local secret file template.

Important:
- Existing functions/api/*.js files are intentionally not deleted or modified.
- The existing functions/package.json is not changed.
- Do not deploy to production during this test.
- Never paste real secrets into chat or commit functions/.secret.local.

Install locally (PowerShell, from the project root)
---------------------------------------------------

1. Keep your backups. Copy the new files into your project:
   - Replace functions/index.js with this package's functions/index.js.
   - Replace firebase.json with this package's firebase.json.
   - Leave functions/api/ and functions/package.json as they are.

2. Create the emulator secret file:
   Copy-Item .\functions\.secret.local.example .\functions\.secret.local

3. Open functions/.secret.local in a local editor and fill in the six values:
   SUPABASE_URL
   SUPABASE_ANON_KEY
   SUPABASE_SERVICE_ROLE_KEY
   GAS_API_URL
   GAS_READ_SECRET
   GAS_WRITE_SECRET

   Use the same values already configured for the old Cloudflare Functions.
   Keep SUPABASE_SERVICE_ROLE_KEY and GAS secrets private.

4. Ensure the local secret file is ignored by Git. Add this line to the root .gitignore
   if it is not already present:
   functions/.secret.local

5. Start both emulators from the project root:
   firebase emulators:start --only hosting,functions

6. Test the site through the Hosting emulator URL shown by Firebase.
   Do not use the Functions emulator URL directly for normal browser testing;
   Hosting rewrites should forward /api/* to the matching function.

Endpoints included
------------------
GET    /api/timetable
POST   /api/timetable-change
GET    /api/admin-profile
POST   /api/admin-profile
DELETE /api/admin-profile
POST   /api/notifications

Behavior retained
-----------------
- Supabase Auth access-token validation.
- admin_profiles role checks.
- timetable admin=quick/conflicts/subjects requires quick or deep.
- timetable admin=classMetadata requires a registered admin profile.
- timetable student requests without auth remain possible, as in the current client.
- timetable-change updateTimetableChange requires quick/deep.
- timetable-change updateTimetableBase requires deep.
- admin-profile GET/POST/DELETE requires deep.
- admin-profile DELETE removes both admin_profiles and the Supabase Auth user.
- The final deep administrator cannot be deleted.
- notifications insert/delete requires quick/deep.

Before production deployment
-----------------------------
The local emulator package uses functions/.secret.local. Production Functions secrets
must be configured separately with Firebase Secret Manager before deployment.
No production deployment is performed by these instructions.
