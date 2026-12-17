# Project rules

- YouTube videos are found server-side in `src/lib/youtube.server.ts` (public results page + oEmbed embeddability check, no API key) and shown only through `src/components/VideoTile.tsx`. Why: YouTube removed `listType=search` embeds, so players need a concrete video id.
