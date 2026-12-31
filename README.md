# flight-recap

**Open it: https://duc-ph.github.io/flight-recap/**

A web page that turns your flights into an animated map video, 1080x1920, for stories and reels.

1. Choose one year, several years or your whole life.
2. Copy the prompt into an AI assistant that can see your calendar. It lists your flights, and asks you about gaps.
3. Paste the list and check it.
4. Make the video and save it as an MP4 file.

There is no server. The flights stay in the browser, which draws, scores and encodes the video.

## Run it on your computer

```
python3 -m http.server 8000
```

Then open http://localhost:8000. There is no build step. Browsers only make videos on `localhost` or over HTTPS.

Run the tests with `npm test`. They need Node 22 and no packages.
After a change to a script or style, run `npm run stamp`, so that browsers load the new version.

## Files

| Path | Content |
|---|---|
| `js/flights.js` | Reads and checks the pasted list, and writes the prompt |
| `js/timeline.js` | Routes, timing and camera |
| `js/draw.js` | Draws one frame |
| `js/music.js` | Synthesises the music |
| `js/export.js` | Encodes the MP4 file with WebCodecs |
| `tools/build_assets.py` | Builds the map tiles and the airport list in `assets/` |

## Sources

- Map imagery: NASA Blue Marble Next Generation (public domain), drawn on a globe with WebGL (`js/globe.js`)
- Borders, land and country names: Natural Earth (public domain)
- Airports: OurAirports (public domain)
- Fonts: DM Sans and Space Mono (SIL Open Font License)
- MP4 writer: [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) (MIT)

## The Python version

The first version was a Python script, which makes one video from `flights.json`. It is separate from the web page.

The finished video is [`flights-2026.mp4`](flights-2026.mp4).

### Make the video

You need Python 3 and `ffmpeg`. On a Linux server, skia also needs `libegl1` and `libgl1`.

```
pip install -r requirements.txt
./fetch_assets.sh
python3 render.py --out flights-2026.mp4
```

The first run builds a map texture of about 1.5 GB in `cache/`. Later runs reuse it.

To look at one moment, render a single frame:

```
python3 render.py --still 12.5 --out out/frame.png
```

The music is an original track that `music.py` synthesises, so there is no licence to clear.
Flights start on its beats. Change `BEAT` in `render.py` to change the speed of both.
Use `--silent` to leave the music out.

### Change the flights

Edit `flights.json`. Give each airport a city name and coordinates, and list the flights in order.
Dates are local to the departure airport. If you do not know the day, write only the month, such as `2026-09`.
The flight number is for reference; the video does not show it.

If a flight does not start where the previous one ended, the camera moves there and no line is drawn.

Distances are great-circle distances. The drawn curves are bowed a little, so that repeated routes stay visible.
