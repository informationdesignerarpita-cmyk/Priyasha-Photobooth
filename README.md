# 📸 Photobooth

A simple digital photobooth in plain HTML, CSS and JS. There's no login and no backend, and nothing gets uploaded.

**Start → 3‑2‑1 → four photos → one vertical strip** with the event title and today's date printed at the bottom.

## Files

| File | What it does |
|---|---|
| `index.html` | The page |
| `style.css` | Lilac theme, mobile layout |
| `app.js` | Camera, countdown, strip maker, gallery, reel, exports |
| `gif.js` | Small built-in GIF encoder (no libraries) |
| `sw.js` | Lets the booth load offline after the first visit |

## Host it for free

The camera only works on an **https** link, which both of these give you.

**Netlify (easiest):** go to <https://app.netlify.com/drop> and drag the whole `photobooth` folder onto the page. You get a link straight away.

**GitHub Pages:**
1. Create a new public repo and upload these five files to it.
2. Open the repo's **Settings → Pages**. Under Source, choose *Deploy from a branch*, then pick `main` and `/ (root)`.
3. After about a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

**To try it on your own computer:** run `python3 -m http.server` in this folder and open <http://localhost:8000>. Opening `index.html` directly from disk (`file://`) can block the camera.

## Using it

- **Edit title:** tap *Edit title* in the top corner. "Priyasha's" stays fixed and you only change the occasion (28th, Graduation, Wedding…). The title shows on the page and on every new strip, and the browser remembers it for next time. Strips you already took keep the title they were made with. To change the fixed name itself, edit `NAME` at the top of `app.js`.
- **Decorate:** after the four photos, the strip opens in *Decorate*. Tap a sticker to add it, drag it to move, drag the ↻ corner to resize and rotate, and tap × (or *Remove sticker*) to delete it. Word stickers (yay!, xoxo, party!…) are plain serif text with no background: type your own in *Write your own…* and tap *Add*, pick a *Text colour*, and tap a word already on the strip to recolour it. Pick a plain strip colour from the swatches; the last colour picked becomes the default for new strips.
- **Frames:** in *Decorate*, choose *Classic*, *Polaroid* (tilted instant-photo cards) or *Film strip* (classic black film with big square sprocket holes: the four photos fill their frames uncropped and the fifth frame is the title card; other strip colours give a dark tinted film). The last frame picked becomes the default.
- **Edges:** in *Decorate*, pick an *Edge style* (solid, lace, glitter, flowers, pearls, polka, ric-rac, stitch, candy stripe or checker), an *Edge colour* (including gold and silver), and/or *Edge emojis* that run all the way round the strip. The last edge picked becomes the default for new strips. Tap any strip on the wall to decorate it again later.
- **Download or share:** *Download strip* saves just the finished strip as a PNG, with its stickers and colour. On phones the *Share* button opens the share sheet (WhatsApp, Photos and so on).
- **Gallery:** strips are saved in the browser on that device, so they survive a refresh. Use *Clear gallery* to start fresh for a new event. If the device can't save (private browsing, storage full) a message says so, so download the strips you want to keep. Safari can clear saved data from sites you haven't visited in a while, so download favourites after the party.
- **Offline:** after the first visit the booth loads even with no internet (handy at a venue with bad Wi‑Fi). Updates arrive the next time it's opened online.
- **Arrange:** tap *🖼 Arrange* on the wall to put several strips together in one picture. Tap strips to pick them (up to 12, numbered in order), choose a layout (Fan, Spread, Stack, Scatter, Cascade; tap again or *Shuffle* for a new variation), pick a background (colours, confetti or see-through), and drag any strip to move it. *Save image* downloads it as a PNG.
- **Play Reel:** a fullscreen slideshow of every strip with a title card at the start. Tap the left or right side (or use the arrow keys) to skip, and press Esc or × to close.
- **Export reel:**
  - **Video** has smooth fades. It records in real time (about 3 seconds per strip) and saves as MP4 in Safari and newer Chrome, or as WebM elsewhere.
  - **GIF** loops everywhere and is a simpler slideshow.
- **Camera feel:** each photo plays a beep countdown and a shutter click, with shutter blades and a flash. After the fourth photo the strip prints out of a little camera and develops (tap to skip). Use *Sound on/off* at the top to mute; it's remembered.
- **Keyboard:** Space starts the booth, which is handy with a laptop.

## Two ways to run it

- **One shared booth:** open the link on a laptop or iPad and leave it on the Start screen. The screen stays awake while the camera is on (in browsers that support it). At the end of the night, tap *Play Reel* and export it.
- **On a video call:** send everyone the link. Each person makes and downloads strips on their own device. Galleries are per device, so to make a group reel, have friends send their strips to one person.

## Tweaks

The settings are at the top of `app.js`: fixed name and default occasion, strip colour (`STRIP_BG`), number of shots, countdown length, reel timing and strip colours.
