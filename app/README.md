# Relio in the browser

The app is served at `/app/`. Run `node dev-server.js` in `UI/` and open http://localhost:4173/app/. The public sample editor at http://localhost:4173/sample uses prepared media and timed captions. It works without a sign-in or an AI request.

- The website and app share a Supabase session. The phone handoff opens `/app/create` or `/app/live/new`. See [Auth and Resend setup](../AUTH-SETUP.md) for the redirect list, templates and delivery events.
- [Create](create.js) shows a quote from `my_analysis_quote` before analysis. The chosen range determines the clip target. The server calculates the charge from the original recording and prior usage. The gateway checks and reserves minutes even if the estimate is stale.
- The editor reads and renders video through WebCodecs and [Mediabunny](../vendor/MEDIABUNNY-LICENSE). Decoding, HEVC and 4K depend on the browser and device. The public samples offer MP4 and WebM sources and use the same framing, caption and rendering code.
- Audio excerpts and selected frames for analysis go through `/api/gemini` on the site or `/gateway` in development. The server holds the AI key.
- IndexedDB holds local projects and files. Projects and folders sync to the signed-in account. Source videos upload separately when there is space. The daily server job expires projects according to plan. The browser displays the deadline and reconciles confirmed cloud deletions after a complete sync.

## Checks

From the repository root, run the offline tests with Node.js.

```sh
node --test UI/api/*.test.js UI/*check.js UI/app/engine/*.test.mjs UI/app/tests/*.test.mjs UI/app/{eta,tour}.test.mjs UI/app/{games,live}/*.test.mjs
```

Set `CHROME` to a headless Chromium executable for the games banner test. To exercise codecs and storage, use an isolated browser profile on the local site. The following checks create temporary local fixtures and do not request analysis.

```js
await import('/app/tests/compatibility.browser.test.js').then(m => m.checkSampleClips())
await import('/app/tests/clipping.browser.test.js').then(m => m.runClippingBrowserChecks())
```

The clipping checks need a browser that can encode and decode H.264 and AAC. The compatibility checks also cover browsers that lack one of the source formats.
