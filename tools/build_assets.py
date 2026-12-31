#!/usr/bin/env python3
"""Build the static map and airport data in docs/assets/ from public-domain sources.

  pip install numpy opencv-python-headless fonttools brotli
  python3 tools/build_assets.py CACHE_DIR
"""
import csv
import json
import math
import sys
import urllib.request
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

OUT = Path(__file__).resolve().parent.parent / "docs" / "assets"
SOURCES = {
    "bluemarble.jpg": "https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/"
                      "bmng-topography-bathymetry/july/world.topo.bathy.200407.3x21600x10800.jpg",
    "borders.geojson": "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
                       "ne_50m_admin_0_boundary_lines_land.geojson",
    "land50.geojson": "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_land.geojson",
    "countries.geojson": "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
                         "ne_110m_admin_0_countries.geojson",
    "airports.csv": "https://davidmegginson.github.io/ourairports-data/airports.csv",
}
TILE, ZOOM = 512, 5      # the world is TILE * 2**ZOOM pixels wide on the most detailed level

# The city that travellers name, where the airport's own municipality is a suburb.
CITY = dict(p.split("=") for p in """NRT=Tokyo HND=Tokyo ICN=Seoul GMP=Seoul KIX=Osaka ITM=Osaka NGO=Nagoya CTS=Sapporo
FUK=Fukuoka OKA=Okinawa TPE=Taipei TSA=Taipei PVG=Shanghai SHA=Shanghai PEK=Beijing PKX=Beijing CAN=Guangzhou SZX=Shenzhen
TFU=Chengdu CTU=Chengdu HKG=Hong_Kong MFM=Macau MNL=Manila CEB=Cebu CRK=Clark KUL=Kuala_Lumpur SZB=Kuala_Lumpur
CGK=Jakarta HLP=Jakarta DPS=Bali SIN=Singapore BKK=Bangkok DMK=Bangkok HKT=Phuket CNX=Chiang_Mai USM=Koh_Samui
SGN=Ho_Chi_Minh_City HAN=Hanoi DAD=Da_Nang CXR=Nha_Trang PQC=Phu_Quoc HUI=Hue DLI=Da_Lat VCA=Can_Tho HPH=Hai_Phong
VII=Vinh UIH=Quy_Nhon PNH=Phnom_Penh SAI=Siem_Reap  VTE=Vientiane LPQ=Luang_Prabang RGN=Yangon
DEL=Delhi BOM=Mumbai BLR=Bengaluru MAA=Chennai HYD=Hyderabad CCU=Kolkata GOI=Goa GOX=Goa CMB=Colombo MLE=Male DAC=Dhaka
DXB=Dubai DWC=Dubai AUH=Abu_Dhabi DOH=Doha IST=Istanbul SAW=Istanbul ESB=Ankara TLV=Tel_Aviv AMM=Amman CAI=Cairo
LHR=London LGW=London STN=London LTN=London LCY=London SEN=London CDG=Paris ORY=Paris BVA=Paris FRA=Frankfurt HHN=Frankfurt
MUC=Munich BER=Berlin DUS=Dusseldorf CGN=Cologne AMS=Amsterdam BRU=Brussels CRL=Brussels ZRH=Zurich GVA=Geneva
BSL=Basel VIE=Vienna MXP=Milan LIN=Milan BGY=Milan FCO=Rome CIA=Rome VCE=Venice TSF=Venice NAP=Naples BLQ=Bologna
FLR=Florence PSA=Pisa BCN=Barcelona MAD=Madrid AGP=Malaga PMI=Palma TFS=Tenerife TFN=Tenerife LIS=Lisbon OPO=Porto
FNC=Madeira ATH=Athens JTR=Santorini SKG=Thessaloniki CPH=Copenhagen ARN=Stockholm BMA=Stockholm NYO=Stockholm OSL=Oslo
TRF=Oslo HEL=Helsinki KEF=Reykjavik DUB=Dublin EDI=Edinburgh GLA=Glasgow MAN=Manchester BHX=Birmingham PRG=Prague
BUD=Budapest WAW=Warsaw WMI=Warsaw KRK=Krakow OTP=Bucharest SOF=Sofia BEG=Belgrade ZAG=Zagreb SVO=Moscow DME=Moscow
VKO=Moscow LED=Saint_Petersburg KBP=Kyiv IEV=Kyiv JFK=New_York LGA=New_York EWR=New_York BOS=Boston PHL=Philadelphia
IAD=Washington DCA=Washington BWI=Baltimore CLT=Charlotte ATL=Atlanta MCO=Orlando MIA=Miami FLL=Fort_Lauderdale TPA=Tampa
ORD=Chicago MDW=Chicago DTW=Detroit CLE=Cleveland CVG=Cincinnati MSP=Minneapolis MCI=Kansas_City STL=St._Louis BNA=Nashville
MSY=New_Orleans DFW=Dallas DAL=Dallas IAH=Houston HOU=Houston AUS=Austin SAT=San_Antonio DEN=Denver SLC=Salt_Lake_City
PHX=Phoenix LAS=Las_Vegas LAX=Los_Angeles SFO=San_Francisco OAK=Oakland SJC=San_Jose SMF=Sacramento SAN=San_Diego
PDX=Portland SEA=Seattle HNL=Honolulu OGG=Maui KOA=Kona LIH=Kauai ANC=Anchorage RDU=Raleigh YYZ=Toronto YTZ=Toronto
YUL=Montreal YVR=Vancouver YYC=Calgary YOW=Ottawa YHZ=Halifax MEX=Mexico_City NLU=Mexico_City CUN=Cancun GDL=Guadalajara
SJD=Cabo PVR=Puerto_Vallarta HAV=Havana SJO=San_José PTY=Panama_City BOG=Bogota MDE=Medellin CTG=Cartagena UIO=Quito
LIM=Lima CUZ=Cusco SCL=Santiago EZE=Buenos_Aires AEP=Buenos_Aires GRU=São_Paulo CGH=São_Paulo VCP=São_Paulo
GIG=Rio_de_Janeiro SDU=Rio_de_Janeiro BSB=Brasilia CNF=Belo_Horizonte FLN=Florianópolis MVD=Montevideo JNB=Johannesburg
CPT=Cape_Town DUR=Durban NBO=Nairobi ADD=Addis_Ababa LOS=Lagos ACC=Accra CMN=Casablanca RAK=Marrakesh TUN=Tunis
SYD=Sydney MEL=Melbourne AVV=Melbourne BNE=Brisbane PER=Perth ADL=Adelaide CNS=Cairns OOL=Gold_Coast HBA=Hobart
AKL=Auckland WLG=Wellington CHC=Christchurch ZQN=Queenstown NAN=Nadi PPT=Tahiti RUH=Riyadh JED=Jeddah MCT=Muscat
KWI=Kuwait_City BAH=Bahrain KHI=Karachi LHE=Lahore ISB=Islamabad KTM=Kathmandu TAS=Tashkent ALA=Almaty TBS=Tbilisi""".split())
# Closed airports that older trips may use.
CLOSED = [["TXL", "Berlin", "DE", 52.5597, 13.2877, 3], ["THF", "Berlin", "DE", 52.4730, 13.4039, 3],
          ["ISL", "Istanbul", "TR", 40.9769, 28.8146, 3], ["SXF", "Berlin", "DE", 52.38, 13.5225, 3],
          ["REP", "Siem Reap", "KH", 13.4107, 103.8130, 3]]


def fetch(cache):
    cache.mkdir(parents=True, exist_ok=True)
    for name, url in SOURCES.items():
        if not (cache / name).exists():
            print("downloading", name)
            tmp = cache / (name + ".part")
            urllib.request.urlretrieve(url, tmp)
            tmp.rename(cache / name)


def grade(bgr):
    """Lift the oceans to a clear blue and cool the land."""
    f = bgr.astype(np.float32) / 255
    b, g, r = f[..., 0], f[..., 1], f[..., 2]
    sea = np.clip((b - np.maximum(r, g * 0.8) - 0.01) * 25, 0, 1)[..., None]
    water = np.stack([0.38 + 0.62 * b, 0.19 + 0.80 * g, 0.07 + 0.75 * r], -1)
    luma = (0.2 * b + 0.6 * g + 0.2 * r)[..., None]
    land = (0.6 * f + 0.4 * luma) * np.float32([0.88, 0.86, 0.80]) + np.float32([0.18, 0.17, 0.08])
    return (np.clip(water * sea + land * (1 - sea), 0, 1) * 255).astype(np.uint8)


def tile_row(job):
    """Cut one row of tiles on every level that starts at this row of the most detailed level."""
    cache, ty = job
    n = TILE * 2 ** ZOOM
    src = np.load(cache / "src.npy", mmap_mode="r")
    y = 180 - (np.arange(ty * TILE, (ty + 1) * TILE) + 0.5) * 360 / n
    lat = np.degrees(2 * np.arctan(np.exp(np.radians(y))) - np.pi / 2)
    rows = np.clip((90 - lat) * src.shape[0] / 180 - 0.5, 0, src.shape[0] - 1)
    lo = max(int(rows[0]) - 1, 0)
    part = np.ascontiguousarray(src[lo:int(rows[-1]) + 3])
    mx, my = np.meshgrid(((np.arange(n) + 0.5) * src.shape[1] / n - 0.5).astype(np.float32), (rows - lo).astype(np.float32))
    img = grade(cv2.remap(part, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE))
    save(img, ZOOM, ty)
    return cv2.resize(img, (n // 2, TILE // 2), interpolation=cv2.INTER_AREA)


def save(row, z, ty):
    folder = OUT / "tiles" / str(z)
    folder.mkdir(parents=True, exist_ok=True)
    for tx in range(row.shape[1] // TILE):
        cv2.imwrite(str(folder / f"{tx}-{ty}.webp"), row[:, tx * TILE:(tx + 1) * TILE], [cv2.IMWRITE_WEBP_QUALITY, 78])


def tiles(cache):
    if not (cache / "src.npy").exists():
        np.save(cache / "src.npy", cv2.imread(str(cache / "bluemarble.jpg")))
    with Pool(4) as pool:
        img = np.concatenate(pool.map(tile_row, [(cache, y) for y in range(2 ** ZOOM)], chunksize=1))
    for z in range(ZOOM - 1, -1, -1):
        for ty in range(2 ** z):
            save(img[ty * TILE:(ty + 1) * TILE], z, ty)
        if z:
            img = cv2.resize(img, (img.shape[1] // 2, img.shape[0] // 2), interpolation=cv2.INTER_AREA)


def lines_of(geom):
    t, c = geom["type"], geom["coordinates"]
    if t == "LineString":
        return [c]
    if t in ("MultiLineString", "Polygon"):
        return c
    return [ring for poly in c for ring in poly]


def thin(line, digits):
    out = []
    for p in line:
        q = [round(p[0], digits), round(p[1], digits)]
        if not out or q != out[-1]:
            out.append(q)
    return [v for q in out for v in q]


def features(cache, name):
    return json.loads((cache / name).read_text())["features"]


def vectors(cache):
    borders = [thin(line, 2) for f in features(cache, "borders.geojson") for line in lines_of(f["geometry"])]
    land = []
    for f in features(cache, "land50.geojson"):
        for line in lines_of(f["geometry"]):
            a = np.array(line)[:, :2]
            if np.ptp(a[:, 0]) * np.ptp(a[:, 1]) >= 0.3:
                land.append(thin(line, 1))
    labels = []
    for f in features(cache, "countries.geojson"):
        p = f["properties"]
        big = max((np.array(r) for r in lines_of(f["geometry"])), key=lambda r: np.ptp(r[:, 0]) * np.ptp(r[:, 1]))
        size = math.sqrt(np.ptp(big[:, 0]) * np.ptp(big[:, 1]))
        name = p["ADMIN"].replace("United States of America", "United States").upper()
        labels.append([name, round(p["LABEL_X"], 2), round(p["LABEL_Y"], 2), round(size, 1)])
    dump("map.json", dict(borders=borders, land=land, labels=labels))


def airports(cache):
    """[code, city, country, lat, lon, size 1-3] per airport with an IATA code."""
    best = {a[0]: a for a in CLOSED}
    rank = {"large_airport": 3, "medium_airport": 2, "small_airport": 1, "seaplane_base": 1}
    with open(cache / "airports.csv", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            code, size = r["iata_code"].strip(), rank.get(r["type"], 0)
            if len(code) != 3 or not code.isalpha() or not size:
                continue
            if size == 1 and r["scheduled_service"] != "yes":
                continue
            city = CITY.get(code, "").replace("_", " ") or r["municipality"].split("(")[0].split(",")[0].split(" / ")[0].strip() or r["name"]
            row = [code, city, r["iso_country"], round(float(r["latitude_deg"]), 3), round(float(r["longitude_deg"]), 3), size]
            if code not in best or best[code][5] < size:
                best[code] = row
    missing = set(CITY) - set(best)
    if missing:
        print("city names without an airport:", sorted(missing))
    print(len(best), "airports")
    dump("airports.json", sorted(best.values()))


def dump(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    cache = Path(sys.argv[1]).resolve()
    fetch(cache)
    vectors(cache)
    airports(cache)
    tiles(cache)
