# flight-recap

An animated map of a year of flights, as a vertical video (1080x1920) for stories and reels.

The finished video is [`flights-2026.mp4`](flights-2026.mp4).

## Make the video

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

## Change the flights

Edit `flights.json`. Give each airport a city name and coordinates, and list the flights in order.
Dates are local to the departure airport. If you do not know the day, write only the month, such as `2026-09`.
The flight number is for reference; the video does not show it.

If a flight does not start where the previous one ended, the camera moves there and no line is drawn.

Distances are great-circle distances. The drawn curves are bowed a little, so that repeated routes stay visible.

## Sources

- Map imagery: NASA Blue Marble Next Generation (public domain)
- Borders, land and labels: Natural Earth (public domain)
- Fonts: DM Sans and Space Mono (SIL Open Font License, in `assets/fonts`)
