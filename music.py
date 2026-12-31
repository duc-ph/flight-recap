"""An original, cheerful backing track, synthesised to match the video's timeline.

Ukulele strums, bass, light drums, a whistled tune and bells. Flights start on beats, and the
harmony is counted back from the end of the last flight, so that it resolves on the landing.
"""
import wave

import numpy as np

RATE = 48000
SWING = 0.57             # position of the off-beat within a beat
# Chord per bar: bass note, then ukulele notes (MIDI)
C, G, AM, F = (36, 60, 64, 67, 72), (43, 59, 62, 67, 71), (45, 60, 64, 69, 72), (41, 60, 65, 69, 72)
CHORDS = [C, G, AM, F, C, AM, F, G]
TUNE = [                 # (beat, note, length) per bar
    [(0, 76, 1), (1, 79, .5), (1.5, 79, 1), (2.5, 81, .5), (3, 79, 1)],
    [(0, 74, 1), (1, 79, .5), (1.5, 79, 1), (2.5, 83, .5), (3, 79, 1)],
    [(0, 84, 1), (1, 81, .5), (1.5, 81, 1), (2.5, 79, .5), (3, 76, 1)],
    [(0, 77, 1), (1, 81, 1), (2, 79, 1), (3, 77, 1)],
    [(0, 76, 1), (1, 79, .5), (1.5, 79, 1), (2.5, 84, .5), (3, 79, 1)],
    [(0, 81, 1), (1, 84, .5), (1.5, 83, 1), (2.5, 81, .5), (3, 76, 1)],
    [(0, 77, 1), (1, 81, .5), (1.5, 84, 1), (2.5, 81, .5), (3, 77, 1)],
    [(0, 79, 1), (1, 81, 1), (2, 83, 1), (3, 86, 1)],
]
rng = np.random.default_rng(2026)


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def times(sec):
    return np.arange(int(sec * RATE)) / RATE


def lowpass(x, cutoff):
    spec = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    return np.fft.irfft(spec / (1 + (f / cutoff) ** 4), len(x))


def pluck(note, sec=1.1):
    """Karplus-Strong string, computed one period at a time."""
    period = RATE / hz(note) - 0.5
    p = int(period)
    frac = period - p
    x = np.arange(p) / p                                 # string pulled aside at 1/6 of its length
    cur = np.where(x < 1 / 6, 6 * x, (1 - x) * 6 / 5) - 0.5
    cur = cur + 0.12 * lowpass(rng.uniform(-1, 1, p), 3500)
    out = [cur]
    for _ in range(int(sec * RATE / p)):
        prev = np.concatenate([out[-2][-2:] if len(out) > 1 else cur[-2:], cur])
        a, b, c = prev[2:], prev[1:-1], prev[:-2]
        cur = 0.99 * 0.5 * ((1 - frac) * (a + b) + frac * (b + c))
        out.append(cur)
    y = np.concatenate(out)[:int(sec * RATE)]
    return y * np.minimum(1, (sec - times(sec)[:len(y)]) / 0.05) / (np.abs(y).max() + 1e-9)


def whistle(note, sec):
    t = times(sec + 0.08)
    vib = 0.006 * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.15) / 0.2, 0, 1)
    slide = -0.03 * np.exp(-t / 0.025)
    ph = 2 * np.pi * np.cumsum(hz(note) * (1 + vib + slide)) / RATE
    env = np.minimum(np.clip(t / 0.03, 0, 1), np.clip((sec + 0.08 - t) / 0.08, 0, 1))
    return (np.sin(ph) + 0.12 * np.sin(2 * ph) + 0.04 * np.sin(3 * ph)) * env


def bell(note, sec=1.6):
    t = times(sec)
    f = hz(note)
    return (np.sin(2 * np.pi * f * t) * np.exp(-t * 3.5) + 0.35 * np.sin(2 * np.pi * 2.76 * f * t) * np.exp(-t * 9)
            + 0.15 * np.sin(2 * np.pi * 5.4 * f * t) * np.exp(-t * 18)) * np.clip((sec - t) / 0.1, 0, 1)


def bass(note, sec):
    t = times(sec)
    f = hz(note)
    env = np.minimum(np.clip(t / 0.006, 0, 1), np.clip((sec - t) / 0.04, 0, 1)) * np.exp(-t * 2.2)
    return (np.sin(2 * np.pi * f * t) + 0.45 * np.sin(4 * np.pi * f * t) + 0.15 * np.sin(6 * np.pi * f * t)) * env


def kick():
    t = times(0.28)
    return np.sin(2 * np.pi * (48 * t + 95 * 0.03 * (1 - np.exp(-t / 0.03)))) * np.exp(-t * 14)


def clap():
    t = times(0.22)
    n = rng.normal(0, 1, len(t))
    n = lowpass(n, 5500) - lowpass(n, 900)
    env = sum(np.where(t >= d, np.exp(-(t - d) * r), 0) for d, r in ((0, 160), (0.011, 160), (0.022, 26)))
    return n * env / 3


def shaker(sec=0.07):
    t = times(sec)
    n = rng.normal(0, 1, len(t))
    return (n - lowpass(n, 6000)) * np.sin(np.pi * t / sec) ** 2 / 3


def write(path, rec, beat):
    """Write the track for a timeline from render.load_flights as a stereo WAV file."""
    size = int(rec["duration"] * RATE)
    dry, wet = np.zeros((size + RATE * 3, 2)), np.zeros((size + RATE * 3, 2))
    cache = {}

    def add(kind, args, t, gain, pan=0.0, send=0.15):
        key = (kind, args)
        if key not in cache:
            cache[key] = kind(*args)
        y, i = cache[key], int(round(t * RATE))
        if i < 0 or i >= size:
            return
        st = y[:, None] * gain * np.array([np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)])
        dry[i:i + len(y)] += st
        wet[i:i + len(y)] += st * send

    def strum(chord, t, gain, up=False, sec=1.1):
        for k, n in enumerate(reversed(chord[1:]) if up else chord[1:]):
            add(pluck, (n, sec), t + k * 0.011, gain, -0.25 + 0.12 * k)

    end = round(rec["end"] / beat)                       # beat on which the last flight lands
    first = -(-end // 4)                                 # number of bars, the first may be cut short
    for bar in range(first):
        left = first - bar                               # bars left, including this one
        start = end - 4 * left
        idx = -left % 8
        chord = CHORDS[idx]
        full = bar >= 2 and left != 9                    # one quiet bar before the last chorus

        def at(b):
            whole = int(b)
            return (start + whole + (SWING if b % 1 else 0)) * beat

        for b, up, g in ((0, 0, .15), (1, 0, .11), (1.5, 1, .09), (2.5, 1, .10), (3, 0, .12), (3.5, 1, .08)):
            strum(chord, at(b), g, bool(up))
        if bar >= 1:
            for b, n in ((0, chord[0]), (1.5, chord[0]), (2, chord[0] + 7), (3, chord[0] + (12 if chord[0] < 43 else 0))):
                add(bass, (n, 0.42), at(b), .30, 0, .02)
        for b in range(4):
            if full:
                if b % 2 == 0:
                    add(kick, (), at(b), .50, 0, .02)
                else:
                    add(clap, (), at(b), .30, .05, .3)
            if bar >= 1:
                add(shaker, (), at(b), .10, .4, .05)
                add(shaker, (), at(b + .5), .16, .4, .05)
        if bar >= 2:
            for b, n, length in TUNE[idx]:
                add(whistle, (n, round(length * beat * .9, 3)), at(b), .13, .08, .35)
                if left <= 8 and b in (0, 1.5, 3):       # last chorus: bells double the tune
                    add(bell, (n + 12,), at(b), .05, -.35, .4)
    for f in rec["flights"]:                             # a soft bell on every departure
        add(bell, (91,), f["t0"], .035, .3, .5)

    t = end * beat                                       # landing: final chord and a short tag
    strum(C, t, .20, sec=3.0)
    add(kick, (), t, .55, 0, .05)
    add(clap, (), t, .30, 0, .4)
    add(bass, (36, 2.0), t, .34, 0, .02)
    for k, n in enumerate((84, 88, 91, 96)):
        add(bell, (n,), t + k * beat / 2, .08, -.3 + .2 * k, .5)
    strum(G, t + 3 * beat, .14)
    add(bass, (43, .4), t + 3 * beat, .28, 0, .02)
    strum(C, t + 4 * beat, .20, sec=3.0)
    add(kick, (), t + 4 * beat, .5, 0, .05)
    add(bass, (36, 2.0), t + 4 * beat, .32, 0, .02)
    add(bell, (96,), t + 4 * beat, .08, 0, .5)

    # Small room: convolve with decaying noise
    tail = times(1.1)
    n = len(wet) + len(tail)
    for ch in range(2):
        ir = lowpass(rng.normal(0, 1, len(tail)) * np.exp(-tail * 5.5), 5000)
        ir /= np.sqrt((ir ** 2).sum())
        dry[:, ch] += np.fft.irfft(np.fft.rfft(wet[:, ch], n) * np.fft.rfft(ir, n), n)[:len(wet)]
    mix = dry[:size]
    mix = np.tanh(mix / np.percentile(np.abs(mix), 99.9) * 0.9) * 0.8
    left_s = (size - np.arange(size)) / RATE
    mix *= np.clip(left_s / 0.8, 0, 1)[:, None]
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((mix * 32767).astype("<i2").tobytes())
