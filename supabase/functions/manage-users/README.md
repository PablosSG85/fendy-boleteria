# manage-users

The function creates Auth users, writes their `perfiles` row, lists accounts for
the admin panel, and deletes accounts. It uses the existing Supabase project;
it does not create a new project, schema, or table.

## Deploy once

From the repository root, the Supabase project owner should link the existing
project and deploy this function:

```sh
supabase login
supabase link --project-ref <existing-project-ref>
supabase functions deploy manage-users
```

Keep the platform-provided `SUPABASE_URL` and service key available to Edge
Functions. The service key is used only in the function runtime and must never
be added to `index.html` or committed to the repository.

The function checks the caller's signed-in Supabase user and reads their `rol`
from `perfiles` for every request. The browser's `esAdmin()` check only hides
the menu; the server-side check is the authorization boundary.

Deleting an Auth account invalidates refresh tokens, but an access JWT already
issued can remain valid until its expiry. Keep that token lifetime in mind when
removing access; database policies should continue to enforce the profile role.
