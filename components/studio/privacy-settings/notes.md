# privacy-settings

The `/studio/settings` form for §7.6 `travel/settings/privacy.ttl`. Rendering only;
`hooks/studio/use-privacy-settings.ts` reads, validates and writes.

## Every save initialises the containers first

Before every PUT, create and update alike, the hook calls `initialiseContainers({ fetch,
podRoot, webId })` (§4, §5). On a partly initialised Pod, a document created with no
`travel/settings/` ACL inherits `travel/`'s public default and publishes the home region (§4,
"The settings container is owner-only"). A bare `createContainer` would cover that, but skips the
ACP ancestor walk, which is what proves no ancestor ACR grants the public a way in. Updates run it
too: an existing document proves the container exists, not that its access is still right, and
the call is idempotent. If it fails, nothing is PUT, the outcome is `failed` with the detail, and
the form keeps its mode and ETag.
