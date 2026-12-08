# boxsmith-share

Tiny Cloudflare Worker + R2 bucket behind the "Open in Bambu Studio" button. A slicer can only fetch a file from a public URL, and Boxsmith builds the 3MF in the browser, so the button uploads a copy here for 5 minutes (5 MB cap) and then points the slicer at it. The normal Export buttons never touch this.

## Deploy

```sh
cd worker-share
npx wrangler r2 bucket create boxsmith-share
# edit ALLOWED_ORIGINS in wrangler.toml to include your Boxsmith origin
npx wrangler deploy
```

Then build Boxsmith with the Worker's URL:

```sh
VITE_SHARE_ENDPOINT=https://boxsmith-share.<you>.workers.dev npm run build
```

Without `VITE_SHARE_ENDPOINT` the button is hidden. For local dev, put it in `.env.local`.
