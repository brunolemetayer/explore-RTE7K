"""Construit les données du site statique d'exploration (dossier ``site/``).

Pour chaque snapshot demandé, écrit dans ``<out>/data/<clé>/`` :

- ``base.json`` : postes (position, tension max), lignes (tous niveaux de tension,
  limite thermique), groupes, ordre des lignes et groupes de la matrice PTDF et
  somme des PTDF de tous les groupes par ligne (pour la compensation uniforme) ;
- ``ptdf/g/<i>.bin`` : ligne i de la matrice (un groupe, toutes les lignes) ;
- ``ptdf/l/<j>.bin`` : colonne j (une ligne, tous les groupes) ;
  entiers 16 bits little-endian, PTDF x ``scale`` ;
- ``subs/<k>.json.gz`` : schéma unifilaire SVG du poste k, ses organes de coupure
  et ses départs par niveau de tension.

Et ``<out>/data/snapshots.json`` (liste des snapshots), ``<out>/data/geo.json``
(contours des pays).

Usage : ``python -m rte7k.site_build --out site 2021/04/27/recollement-auto-20210427-0100-enrichi.xiidm.bz2 ...``
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import re
import shutil
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd
import pypowsybl as pp
import pypowsybl.loadflow as lf
import pypowsybl.sensitivity as ps

from .data import download_snapshot
from .geo import locate_substations
from .sensitivity import fill_ssh

ASSETS = Path(__file__).resolve().parent.parent / "assets"
SCALE = 10000
# Emprise fixe de la carte (France continentale et Corse), projection équirectangulaire à 46,5°N
LON0, LON1, LAT0, LAT1 = -5.6, 10.0, 41.2, 51.4
KLAT = math.cos(math.radians(46.5))
WIDTH = 1000
SC = WIDTH / ((LON1 - LON0) * KLAT)
HEIGHT = round((LAT1 - LAT0) * SC)


def proj(lon: float, lat: float) -> tuple[float, float]:
    return round((lon - LON0) * KLAT * SC, 2), round((LAT1 - lat) * SC, 2)


def band(v: float) -> int:
    """Niveau de tension usuel (les 400 kV sont codés 380 dans les fichiers)."""
    for lim, kv in ((300, 400), (200, 225), (120, 150), (80, 90), (60, 63), (40, 45)):
        if v >= lim:
            return kv
    return 20


def snapshot_key(path: str) -> tuple[str, str]:
    m = re.search(r"(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})", path)
    y, mo, d, h, mi = m.groups()
    return f"{y}{mo}{d}-{h}{mi}", f"{d}/{mo}/{y} {h}:{mi}"


def build_geo(out: Path) -> None:
    keep = []
    for c in json.loads((ASSETS / "countries.json").read_text()):
        g = c["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        segs = []
        for poly in polys:
            pts = [proj(*p) for p in poly[0]]
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            if max(xs) < -400 or min(xs) > WIDTH + 400 or max(ys) < -400 or min(ys) > HEIGHT + 400:
                continue
            seq, last = [], None
            for x, y in pts:
                x, y = min(max(x, -500), WIDTH + 500), min(max(y, -500), HEIGHT + 500)
                if last and abs(x - last[0]) + abs(y - last[1]) < 0.6:
                    continue
                seq.append(f"{x:.1f} {y:.1f}")
                last = (x, y)
            if len(seq) >= 3:
                segs.append("M" + "L".join(seq) + "Z")
        if segs:
            keep.append({"name": c["name"], "fr": c["id"] == "250", "d": "".join(segs)})
    (out / "geo.json").write_text(json.dumps({"w": WIDTH, "h": HEIGHT, "countries": keep}, separators=(",", ":")))


def line_capacity(n, lines: pd.DataFrame, vl: pd.DataFrame) -> pd.Series:
    """Limite thermique permanente (MW, côté 1, groupe de limites sélectionné). NaN si absente ou aberrante."""
    lim = n.get_operational_limits().reset_index()
    lim = lim[(lim.acceptable_duration == -1) & (lim.side == "ONE") & (lim.type == "CURRENT")]
    if "selected_limits_group_1" in lines:
        sel = lines.selected_limits_group_1.rename("g").reset_index().rename(columns={"id": "element_id"})
        lim = lim.merge(sel, on="element_id")
        lim = lim[lim.group_name == lim.g]
    lim = lim.drop_duplicates("element_id").set_index("element_id").value
    nv = lines.voltage_level1_id.map(vl.nominal_v)
    cap = (math.sqrt(3) * nv * lim.reindex(lines.index) / 1000).round(0)
    cap[(cap <= 0) | (cap > 6000)] = np.nan
    return cap


def build_snapshot(path: str, out: Path, work: Path, osm: pd.DataFrame, odre: pd.DataFrame) -> dict:
    key, label = snapshot_key(path)
    dest = out / key
    if dest.exists():
        shutil.rmtree(dest)
    (dest / "ptdf" / "g").mkdir(parents=True)
    (dest / "ptdf" / "l").mkdir(parents=True)
    (dest / "subs").mkdir(parents=True)
    file = download_snapshot(path, dest=work)
    n = pp.network.load(str(file))

    vl = n.get_voltage_levels()
    vl["kv"] = vl.nominal_v.map(band)
    subs = n.get_substations(all_attributes=True)
    pos = locate_substations(n, osm)
    sub_ids = [s for s in subs.index if not pd.isna(pos.lat.get(s))]
    sidx = {s: i for i, s in enumerate(sub_ids)}
    kvmax = vl.groupby("substation_id").kv.max()

    out_subs = []
    for s in sub_ids:
        x, y = proj(pos.lon[s], pos.lat[s])
        nom = odre.nom_poste.get(s)
        dep = odre.departement.get(s)
        region = subs.regionCvg.get(s) if "regionCvg" in subs else None
        out_subs.append([s, str(nom) if isinstance(nom, str) else s, x, y, int(kvmax.get(s, 0)),
                         1 if pos.source[s] == "osm" else 0, dep if isinstance(dep, str) else "",
                         str(region).title() if isinstance(region, str) else ""])

    li = n.get_lines(all_attributes=True)
    cap = line_capacity(n, li, vl)
    li["s1"] = li.voltage_level1_id.map(vl.substation_id)
    li["s2"] = li.voltage_level2_id.map(vl.substation_id)
    li["kv"] = li.voltage_level1_id.map(vl.kv)
    li = li[li.s1.isin(sidx) & li.s2.isin(sidx)]
    li["on"] = li.connected1 & li.connected2

    g = n.get_generators(all_attributes=True)
    g["sub"] = g.voltage_level_id.map(vl.substation_id)
    # Groupes : connectés (ligne propre de la matrice) et déconnectés, pour pouvoir les reconnecter.
    # Un groupe déconnecté reprend la ligne d'un groupe connecté du même niveau de tension, sinon celle
    # d'un jeu de barres de ce niveau de tension (injection au même endroit en courant continu).
    gens = g[(g.max_p >= 1) & g["sub"].isin(sidx)]
    conn = gens[gens.connected]
    gen_ids = conn.index.tolist()
    variables = list(gen_ids)
    row = {gid: i for i, gid in enumerate(gen_ids)}
    best_in_vl = conn.sort_values("max_p", ascending=False).groupby("voltage_level_id").head(1)
    best_in_vl = dict(zip(best_in_vl.voltage_level_id, best_in_vl.index))
    bb = n.get_busbar_sections(all_attributes=True)
    bb = bb[bb.connected]
    if "bus_id" in bb:
        bb = bb[bb.bus_id.notna() & (bb.bus_id != "")]
    bb_in_vl = bb.groupby("voltage_level_id").head(1)
    bb_in_vl = dict(zip(bb_in_vl.voltage_level_id, bb_in_vl.index))
    for gid, r in gens[~gens.connected].iterrows():
        proxy = best_in_vl.get(r.voltage_level_id)
        if proxy is not None:
            row[gid] = row[proxy]
            continue
        bid = bb_in_vl.get(r.voltage_level_id)
        if bid is None:
            row[gid] = -1
            continue
        if bid not in row:
            row[bid] = len(variables)
            variables.append(bid)
        row[gid] = row[bid]
    mon = li[li.on].index.tolist()

    # PTDF : un seul nœud bilan ; tout transfert équilibré en est indépendant
    fill_ssh(n)
    a = ps.create_dc_analysis()
    a.add_branch_flow_factor_matrix(mon, variables, "m")
    m = a.run(n, parameters=lf.Parameters(distributed_slack=False)).get_branch_flows_sensitivity_matrix("m")
    m = m.loc[variables, mon].to_numpy()
    m = np.nan_to_num(m)
    q = np.clip(np.round(m * SCALE), -32767, 32767).astype("<i2")
    for i in range(q.shape[0]):
        (dest / "ptdf" / "g" / f"{i}.bin").write_bytes(q[i].tobytes())
    qt = np.ascontiguousarray(q.T)
    for j in range(qt.shape[0]):
        (dest / "ptdf" / "l" / f"{j}.bin").write_bytes(qt[j].tobytes())
    col_sum = q[: len(gen_ids)].astype(np.float64).sum(axis=0) / SCALE  # groupes connectés seulement

    lpos = {l: j for j, l in enumerate(mon)}
    out_lines = [[lid, sidx[r.s1], sidx[r.s2], int(r.kv), int(bool(r.on)),
                  None if pd.isna(cap.get(lid)) else int(cap[lid]), lpos.get(lid, -1)]
                 for lid, r in li.iterrows()]
    out_gens = [[gid, sidx[r["sub"]], r.energy_source, round(float(r.max_p)), int(bool(r.connected)), row[gid],
                 r.voltage_level_id] for gid, r in gens.iterrows()]

    base = {"key": key, "label": label, "file": path, "scale": SCALE,
            "subs_fields": ["id", "nom", "x", "y", "kv", "osm", "dep", "region"], "subs": out_subs,
            "lines_fields": ["id", "a", "b", "kv", "on", "cap", "ptdf"], "lines": out_lines,
            "gens_fields": ["id", "sub", "src", "pmax", "on", "row", "vl"], "gens": out_gens,
            "ptdf_sum": [round(float(v), 4) for v in col_sum]}
    (dest / "base.json").write_text(json.dumps(base, separators=(",", ":"), ensure_ascii=False))

    # Détail par poste : schéma unifilaire, organes de coupure, départs
    n2 = pp.network.load(str(file))
    sw = n2.get_switches(all_attributes=True)
    bb = n2.get_busbar_sections()
    buses = n2.get_buses()
    feed = []
    for df, t in ((n2.get_generators(), "G"), (n2.get_loads(), "C"), (n2.get_shunt_compensators(), "S"),
                  (n2.get_dangling_lines(), "X"), (n2.get_static_var_compensators(), "S")):
        feed.append(pd.DataFrame({"id": df.index, "vl": df.voltage_level_id, "t": t, "on": df.connected}))
    for df, t in ((n2.get_lines(), "L"), (n2.get_2_windings_transformers(), "T")):
        for side in "12":
            feed.append(pd.DataFrame({"id": df.index, "vl": df[f"voltage_level{side}_id"], "t": t,
                                      "on": df[f"connected{side}"]}))
    feed = pd.concat(feed)
    feed_by_vl = {v: d for v, d in feed.groupby("vl")}
    vls_by_sub = {s: d.sort_values("nominal_v", ascending=False) for s, d in vl.groupby("substation_id")}
    kinds = {"BREAKER": "B", "DISCONNECTOR": "D", "LOAD_BREAK_SWITCH": "L"}
    tmp = work / "sld"
    tmp.mkdir(exist_ok=True)
    for s in sub_ids:
        svg_f, meta_f = tmp / "s.svg", tmp / "s.json"
        try:
            n2.write_single_line_diagram_svg(s, str(svg_f), str(meta_f))
            svg = svg_f.read_text()
            meta = json.loads(meta_f.read_text())
            switches = {nd["id"]: [nd["equipmentId"], kinds[nd["componentType"]]]
                        for nd in meta["nodes"] if nd.get("componentType") in kinds and nd.get("equipmentId")}
        except Exception:  # noqa: BLE001 - un poste sans schéma ne doit pas bloquer le build
            svg, switches = None, {}
        vls = []
        for v, r in vls_by_sub.get(s, pd.DataFrame()).iterrows():
            f = feed_by_vl.get(v)
            s_ = sw[sw.voltage_level_id == v]
            vls.append({"id": v, "kv": int(r.kv), "jdb": int((bb.voltage_level_id == v).sum()),
                        "noeuds": int((buses.voltage_level_id == v).sum()), "ouverts": int(s_.open.sum()),
                        "organes": len(s_),
                        "departs": [] if f is None else [[i, t, int(bool(o))] for i, t, o in zip(f.id, f.t, f.on)]})
        detail = {"id": s, "svg": svg, "sw": switches, "vls": vls}
        with gzip.open(dest / "subs" / f"{sidx[s]}.json.gz", "wt", encoding="utf-8") as fh:
            json.dump(detail, fh, separators=(",", ":"), ensure_ascii=False)
    return {"key": key, "label": label, "file": path, "subs": len(out_subs), "lines": len(out_lines),
            "gens": len(gen_ids)}


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("snapshots", nargs="+", help="chemins des fichiers dans le dépôt Hugging Face")
    p.add_argument("--out", default="site", help="dossier du site (les données vont dans <out>/data)")
    p.add_argument("--work", default=None, help="dossier de travail (téléchargements)")
    args = p.parse_args(argv)
    out = Path(args.out) / "data"
    out.mkdir(parents=True, exist_ok=True)
    work = Path(args.work or tempfile.mkdtemp())
    work.mkdir(parents=True, exist_ok=True)
    osm = pd.read_csv(ASSETS / "osm_rte_substations.csv")
    odre = pd.read_csv(ASSETS / "postes_rte_odre.csv").set_index("code_poste")
    build_geo(out)
    index = []
    for path in args.snapshots:
        info = build_snapshot(path, out, work, osm, odre)
        print(info, flush=True)
        index.append(info)
    (out / "snapshots.json").write_text(json.dumps(index, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
