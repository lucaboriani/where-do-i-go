# StudioHeader notes

## The signed-in-as line is owner-only

`ownerWebId` is non-null only in the owner view. The not-owner view renders its
own "You are signed in as …" paragraph in the body, so showing this line there
would blur the two states; `e2e/solid-login.spec.ts` relies on the line's exact
wording (`Signed in as ${webId}.`) to tell them apart.

## Pinned, and why it truncates

`sticky top-0` keeps the title and Sign out in reach while a long editor
scrolls. A WebID has no length limit, so the line truncates inside a `min-w-0`
column rather than pushing Sign out off a phone screen.

## Trips link

Shown with Sign out (same `canSignOut` condition) so the editor always has a
way back to the trip list at `/studio`; styled like Sign out.
