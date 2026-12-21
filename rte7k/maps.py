"""Carte interactive (Leaflet via folium) d'un snapshot RTE7000 géolocalisé."""
from __future__ import annotations

import folium
import pandas as pd

# Couleurs habituelles des niveaux de tension RTE
VOLTAGE_COLORS = {400: "#d62728", 225: "#2ca02c", 150: "#17becf", 90: "#ff7f0e", 63: "#9467bd", 45: "#8c564b", 20: "#7f7f7f"}
SOURCE_COLORS = {"NUCLEAR": "#e6ab02", "HYDRO": "#1f78b4", "THERMAL": "#7f7f7f", "WIND": "#66a61e",
                 "SOLAR": "#ff7f00", "OTHER": "#a6761d"}


def _band(v: float) -> int:
    """Nominal IIDM (380 kV dans les fichiers RTE) -> niveau usuel (400 kV)."""
    return 400 if v >= 300 else 225 if v >= 200 else 150 if v >= 120 else 90 if v >= 80 else 63 if v >= 60 else 45 if v >= 40 else 20


def _fc(features):
    return {"type": "FeatureCollection", "features": features}


def _point_layer(name, features, show, radius_key="r"):
    return folium.GeoJson(
        _fc(features), name=name, show=show,
        marker=folium.CircleMarker(radius=3, fill=True, weight=1, fill_opacity=0.7),
        style_function=lambda f: {"color": f["properties"]["color"], "fillColor": f["properties"]["color"],
                                  "radius": f["properties"][radius_key]},
        tooltip=folium.GeoJsonTooltip(fields=["label"], labels=False),
    )


def build_map(network, positions: pd.DataFrame, min_kv: float = 60, show_generators: bool = True) -> folium.Map:
    """Postes, lignes (une couche par niveau de tension) et capacités de production, sur fond de carte Esri."""
    vl = network.get_voltage_levels()[["substation_id", "nominal_v"]]
    subs = network.get_substations(all_attributes=True)
    pos = positions[["lat", "lon", "source"]].dropna(subset=["lat"])

    # Fonds Esri : les tuiles OpenStreetMap refusent les pages ouvertes en local (file://, sans Referer)
    m = folium.Map(location=[46.6, 2.5], zoom_start=6, tiles=None, prefer_canvas=True)
    for i, (name, service) in enumerate([("Esri gris clair", "Canvas/World_Light_Gray_Base"),
                                          ("Esri topographique", "World_Topo_Map")]):
        folium.TileLayer(f"https://server.arcgisonline.com/ArcGIS/rest/services/{service}/MapServer/tile/{{z}}/{{y}}/{{x}}",
                         attr="Tiles &copy; Esri | Positions des postes &copy; contributeurs OpenStreetMap (ODbL)", name=name, overlay=False, control=True, show=i == 0).add_to(m)

    # Lignes : segment droit entre les deux postes (le tracé réel n'est pas dans le fichier)
    lines = network.get_lines(all_attributes=True)
    lines = lines.join(vl.add_suffix("1"), on="voltage_level1_id").join(vl.add_suffix("2"), on="voltage_level2_id")
    lines = lines[(lines.nominal_v1 >= min_kv) & lines.substation_id1.isin(pos.index) & lines.substation_id2.isin(pos.index)]
    lines["kv"] = lines.nominal_v1.map(_band)
    for kv in sorted(lines.kv.unique()):
        feats = []
        for lid, r in lines[lines.kv == kv].iterrows():
            p1, p2 = pos.loc[r.substation_id1], pos.loc[r.substation_id2]
            closed = bool(r.connected1 and r.connected2)
            feats.append({"type": "Feature",
                          "geometry": {"type": "LineString", "coordinates": [[p1.lon, p1.lat], [p2.lon, p2.lat]]},
                          "properties": {"label": f"{lid} ({kv} kV){'' if closed else ' : ouverte'}", "closed": closed}})
        color, weight = VOLTAGE_COLORS[kv], 3 if kv == 400 else 2 if kv == 225 else 1
        folium.GeoJson(_fc(feats), name=f"Lignes {kv} kV", show=kv >= 225,
                       style_function=lambda f, c=color, w=weight: {
                           "color": c, "weight": w, "opacity": 0.9 if f["properties"]["closed"] else 0.5,
                           "dashArray": None if f["properties"]["closed"] else "4 6"},
                       tooltip=folium.GeoJsonTooltip(fields=["label"], labels=False)).add_to(m)

    # Postes, colorés par leur tension la plus haute
    top = vl.groupby("substation_id").nominal_v.max()
    feats = []
    for sid, v in top.items():
        if v < min_kv or sid not in pos.index:
            continue
        kv, p = _band(v), pos.loc[sid]
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p.lon, p.lat]},
                      "properties": {"label": f"{sid} : {kv} kV, région {subs.regionCvg.get(sid, '?')} (position {p.source})",
                                     "color": VOLTAGE_COLORS[kv], "r": 4 if kv == 400 else 3 if kv == 225 else 2}})
    _point_layer("Postes", feats, show=True).add_to(m)

    if show_generators:
        gens = network.get_generators()[["voltage_level_id", "energy_source", "max_p"]].join(vl.substation_id, on="voltage_level_id")
        agg = gens.groupby(["substation_id", "energy_source"]).max_p.sum().reset_index()
        agg = agg[agg.substation_id.isin(pos.index) & (agg.max_p > 0)]
        for src, df in agg.groupby("energy_source"):
            feats = [{"type": "Feature",
                      "geometry": {"type": "Point", "coordinates": [pos.at[r.substation_id, "lon"], pos.at[r.substation_id, "lat"]]},
                      "properties": {"label": f"{r.substation_id} : {src.lower()}, Pmax {r.max_p:.0f} MW",
                                     "color": SOURCE_COLORS.get(src, "#000"), "r": max(2.0, r.max_p ** 0.5 / 3)}}
                     for r in df.itertuples()]
            _point_layer(f"Production {src.lower()} (Pmax)", feats, show=src == "NUCLEAR").add_to(m)

    folium.LayerControl(collapsed=False).add_to(m)
    return m
