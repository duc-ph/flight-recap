#!/bin/sh
# Download the map sources (public domain) into cache/.
set -eu
cd "$(dirname "$0")"
mkdir -p cache
get() { [ -s "cache/$2" ] || { curl -fsSL -o "cache/$2.part" "$1" && mv "cache/$2.part" "cache/$2"; }; }
NASA=https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry
NE=https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson
get "$NASA/july/world.topo.bathy.200407.3x21600x10800.jpg" bluemarble.jpg
get "$NE/ne_50m_admin_0_boundary_lines_land.geojson" borders.geojson
get "$NE/ne_50m_land.geojson" land50.geojson
get "$NE/ne_110m_admin_0_countries.geojson" countries.geojson
