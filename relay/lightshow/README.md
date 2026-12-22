# LightShow relay

A small Cloudflare Worker that LightShow's phone access goes through. It runs on Cloudflare's servers,
not on your computer. The head unit's firewall lets nothing connect in to an app, so the phone and the car
both connect out to the relay instead (the way [idv7lol](https://github.com/ALMSTRA/idv7lol)'s online
store works):

1. On the car, **Custom › TURN ON** shows a QR code: `https://<your relay>/#<box>`, where `<box>` is
   26 random characters, new each time.
2. The phone opens it on its own mobile data. The relay serves the pattern page (`page.html`).
3. **Send to car** leaves the pattern code in the box. While phone access is on the car posts to the box
   over mgu-store's internet (mgu-uplink on your phone's hotspot): every 3 seconds while the phone page is
   open, every 15 while it isn't. It takes the code and answers with the result, which the phone shows.

| Request | Who | |
| --- | --- | --- |
| `GET /` | phone | the pattern page |
| `POST /box/<box>/car` | car | its slots, output names and results; the answer is what the phone sent |
| `GET /box/<box>/state` | phone | the car's slots, whether it is online, results |
| `POST /box/<box>/send` | phone | `{ op: "apply", code }` or `{ op: "remove", slot }` |

What it keeps: per box, the car's eight pattern codes, its output names and the last few results, all
forgotten a day after the car last posted. Nothing identifies the car or its owner. The phone can only put
a pattern code in a slot or put the built-in back: codes carry a check, and the car checks them again
exactly as **ENTER CODE** does. Anyone who has a box's QR code can do that while phone access is on.

## Set it up (once)

You need a Cloudflare account (with two-factor sign-in) and Node.js on your computer.

```sh
cd relay/lightshow
npx wrangler login         # signs in to Cloudflare in the browser; the login stays in your user folder
npx wrangler deploy        # prints the relay's address, e.g. https://lightshow-relay.<subdomain>.workers.dev
```

Then tell LightShow the address, in a file that never goes to git. Create
`apps/lightshow/relay_host.local.js` with the host name (no `https://`):

```js
module.exports = 'lightshow-relay.<subdomain>.workers.dev';
```

and build and install LightShow again (`deploy/make-car-kit.sh lightshow`, `deploy/push-to-car.sh install`).
The build copies it into the app; the repository never has it.

The car needs internet for this: **mgu-uplink** from the [MGU Store](https://github.com/robertnisipeanu/mgu-store),
joined to your phone's hotspot. LightShow's `app.json` says `"internet": true`; the installer
(`deploy/mgu-app-install.sh`) then lists it in mgu-uplink's `apps.d`, as the Store's own installer does.
Without mgu-uplink, Custom says **No internet** and **ENTER CODE** still works.

## Keeping credentials and personal details out of git

- Your Cloudflare login (Wrangler's token) stays in your user folder; `wrangler.toml` has no account id or
  token and needs none.
- The relay's host name names your Cloudflare subdomain, so it lives only in `relay_host.local.js`.
- `.gitignore` keeps out `*.local.js`, `.dev.vars`, `.env` and Wrangler's `.wrangler/` folder.
- `kit/tools/check_secrets.py` refuses a commit that has any of those, a token or key, a real
  `*.workers.dev` host, an email address (other than GitHub noreply ones) or a VIN. Install it once per
  clone as the pre-commit hook: `python kit/tools/check_secrets.py --install`. `--all` checks every file.
- Built packages (`dist/`, `*.mgu`) contain the host and BMW's SDK: never publish them.

## Use and limits

`page.html` is written by `node apps/lightshow/phone_page.js` (with `docs/lightshow-patterns.html`). After
changing the page, run that and `npx wrangler deploy` again.

One phone-access session (15 minutes, the phone page open throughout) is roughly 500 requests; a car with
phone access on and no phone looking, about 4 a minute. Check Cloudflare's current Workers and Durable
Objects plan limits against how many people use your relay. To limit floods, add a rate limiting rule for
the relay in the Cloudflare dashboard (Security › WAF › Rate limiting rules).
