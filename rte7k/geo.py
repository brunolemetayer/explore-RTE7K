"""Géolocalisation des postes RTE.

Les fichiers RTE7000 ne contiennent aucune coordonnée. On les reconstruit à partir
d'OpenStreetMap : les postes RTE y portent leur code à 5 caractères dans la clé
``ref:FR:RTE`` (ex. ``FRAIS``), le même code que l'identifiant de substation IIDM.
Les postes introuvables dans OSM sont placés au barycentre de leurs voisins
électriques (propagation itérative le long des lignes et transformateurs).

Données OSM © contributeurs OpenStreetMap, licence ODbL.
"""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pandas as pd

OVERPASS = "https://overpass-api.de/api/interpreter"
QUERY = '[out:json][timeout:240];nwr["ref:FR:RTE"]["power"="substation"];out center tags;'


def fetch_osm_substations(cache: str | Path = "data/osm_rte_substations.csv", retries: int = 4) -> pd.DataFrame:
    """Postes OSM taggés ``ref:FR:RTE`` : colonnes ref, lat, lon, osm_name, osm_id (mis en cache en CSV)."""
    cache = Path(cache)
    if cache.exists():
        return pd.read_csv(cache)
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    req = urllib.request.Request(OVERPASS, data=body, headers={"User-Agent": "explore-rte7k"})
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                elements = json.load(r)["elements"]
            break
        except OSError:
            if attempt == retries - 1:
                raise
            time.sleep(15 * (attempt + 1))
    rows = []
    for e in elements:
        c = e.get("center", e)
        for ref in e["tags"]["ref:FR:RTE"].split(";"):
            rows.append(dict(ref=ref.strip(), lat=c["lat"], lon=c["lon"],
                             osm_name=e["tags"].get("name"), osm_id=f"{e['type']}/{e['id']}"))
    df = pd.DataFrame(rows).drop_duplicates("ref")
    cache.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(cache, index=False)
    return df


def _substation_edges(network) -> pd.DataFrame:
    """Paires (substation1, substation2) reliées par une ligne ou un transformateur."""
    vl = network.get_voltage_levels()["substation_id"]
    edges = []
    for df in (network.get_lines(), network.get_2_windings_transformers()):
        e = pd.DataFrame({"s1": df.voltage_level1_id.map(vl).values, "s2": df.voltage_level2_id.map(vl).values})
        edges.append(e)
    e = pd.concat(edges)
    return e[e.s1 != e.s2]


def locate_substations(network, osm: pd.DataFrame, max_iter: int = 20) -> pd.DataFrame:
    """Coordonnées de chaque substation du réseau, avec la méthode utilisée (``osm`` ou ``voisins``)."""
    subs = network.get_substations()
    pos = osm.set_index("ref")[["lat", "lon"]].reindex(subs.index)
    pos["source"] = pos.lat.notna().map({True: "osm", False: None})
    e = _substation_edges(network)
    e = pd.concat([e, e.rename(columns={"s1": "s2", "s2": "s1"})])
    for _ in range(max_iter):
        missing = pos.index[pos.lat.isna()]
        if missing.empty:
            break
        known = e[e.s1.isin(missing) & e.s2.isin(pos.index[pos.lat.notna()])]
        if known.empty:
            break
        mean = known.join(pos[["lat", "lon"]], on="s2").groupby("s1")[["lat", "lon"]].mean()
        pos.loc[mean.index, ["lat", "lon"]] = mean.values
        pos.loc[mean.index, "source"] = "voisins"
    return pos


def add_substation_positions(network, positions: pd.DataFrame) -> int:
    """Ajoute l'extension IIDM ``substationPosition`` (utilisée par le NAD géographique). Renvoie le nb de postes placés."""
    p = positions.dropna(subset=["lat", "lon"])
    df = pd.DataFrame({"latitude": p.lat.values, "longitude": p.lon.values}, index=pd.Index(p.index, name="id"))
    network.create_extensions("substationPosition", df)
    return len(df)
