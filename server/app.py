"""API de recalcul pour le site d'exploration RTE7000.

Le site statique (GitHub Pages) appelle cette API quand la topologie n'est plus celle du
snapshot : chaque requête porte la liste des modifications (organes de coupure, départs),
le serveur les applique sur une variante IIDM temporaire du réseau, calcule seulement ce
dont l'écran a besoin, puis supprime la variante. Le réseau d'origine reste intact.

Modifications, comme le site les note : ``[clé, valeur]`` avec
- ``"<poste>|sw|<id organe>"`` et valeur ``true`` = fermé ;
- ``"<poste>|dep|<niveau de tension>/<type>/<id élément>"`` et valeur ``true`` = connecté.

Lancer en local : ``uvicorn server.app:app --port 8000``.
"""
from __future__ import annotations

import base64
import json
import os
import re
import tempfile
import threading
import uuid
from collections import OrderedDict
from pathlib import Path

import numpy as np
import pypowsybl as pp
import pypowsybl.loadflow as lf
import pypowsybl.sensitivity as ps
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from rte7k.data import download_snapshot
from rte7k.sensitivity import fill_ssh

SCALE = 10000
MAX_NETWORKS = int(os.environ.get("RTE7K_MAX_NETWORKS", "2"))
DATA_DIR = Path(os.environ.get("RTE7K_DATA", tempfile.gettempdir())) / "rte7000"
KEY_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})-(\d{4})$")
PARAMS = lf.Parameters(distributed_slack=False)
KINDS = {"BREAKER": "B", "DISCONNECTOR": "D", "LOAD_BREAK_SWITCH": "L"}

app = FastAPI(title="RTE7000 – recalcul après reconfiguration")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("RTE7K_CORS", "*").split(","),
                   allow_methods=["GET", "POST"], allow_headers=["*"])


class Loaded:
    """Un snapshot chargé, prêt pour le calcul DC ; un verrou par réseau (PyPowsybl n'est pas thread-safe)."""

    def __init__(self, key: str):
        y, mo, d, hm = KEY_RE.match(key).groups()
        path = f"{y}/{mo}/{d}/recollement-auto-{y}{mo}{d}-{hm}-enrichi.xiidm.bz2"
        file = download_snapshot(path, dest=DATA_DIR)
        self.net = pp.network.load(str(file))
        fill_ssh(self.net)
        self.base = self.net.get_working_variant_id()
        lines = self.net.get_lines()
        self.monitored = lines[lines.connected1 & lines.connected2].index.tolist()
        self.lock = threading.Lock()


_cache: OrderedDict[str, Loaded] = OrderedDict()
_cache_lock = threading.Lock()


def network(key: str) -> Loaded:
    if not KEY_RE.match(key):
        raise HTTPException(400, "clé de snapshot invalide (AAAAMMJJ-HHMM)")
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    try:
        loaded = Loaded(key)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(404, f"snapshot introuvable : {e}") from e
    with _cache_lock:
        _cache[key] = loaded
        while len(_cache) > MAX_NETWORKS:
            _cache.popitem(last=False)
    return loaded


class Edits(BaseModel):
    edits: list[tuple[str, bool]] = Field(default_factory=list)


class RowsRequest(Edits):
    gens: list[str] = Field(default_factory=list, max_length=200)


class ColRequest(Edits):
    line: str


class Variant:
    """Contexte : variante temporaire avec les modifications appliquées."""

    def __init__(self, lo: Loaded, edits: list[tuple[str, bool]]):
        self.lo, self.edits, self.id = lo, edits, "v" + uuid.uuid4().hex[:8]
        self.failed: list[str] = []

    def __enter__(self):
        n = self.lo.net
        self.lo.lock.acquire()
        n.clone_variant(self.lo.base, self.id)
        n.set_working_variant(self.id)
        sw_open, sw_ids = [], []
        for key, value in self.edits:
            parts = key.split("|", 2)
            if len(parts) != 3:
                continue
            _, kind, rest = parts
            if kind == "sw":
                sw_ids.append(rest)
                sw_open.append(not value)
            elif kind == "dep":
                elem = rest.split("/", 2)[-1]
                try:
                    ok = n.connect(elem) if value else n.disconnect(elem)
                except Exception:  # noqa: BLE001
                    ok = False
                if not ok:
                    self.failed.append(rest)
        if sw_ids:
            known = set(n.get_switches().index)
            keep = [(i, o) for i, o in zip(sw_ids, sw_open) if i in known]
            self.failed += [i for i in sw_ids if i not in known]
            if keep:
                n.update_switches(id=[i for i, _ in keep], open=[o for _, o in keep])
        return self

    def __exit__(self, *exc):
        n = self.lo.net
        n.set_working_variant(self.lo.base)
        n.remove_variant(self.id)
        self.lo.lock.release()

    def connected_gens(self) -> list[str]:
        g = self.lo.net.get_generators()
        return g[g.connected & (g.max_p >= 1)].index.tolist()


def b64(rows: np.ndarray) -> str:
    q = np.clip(np.round(np.nan_to_num(rows) * SCALE), -32767, 32767).astype("<i2")
    return base64.b64encode(q.tobytes()).decode()


@app.get("/health")
def health():
    return {"ok": True, "loaded": list(_cache)}


@app.get("/api/{key}/lines")
def lines(key: str):
    """Ordre des lignes surveillées (celui des PTDF renvoyées par /rows)."""
    return {"lines": network(key).monitored}


@app.post("/api/{key}/rows")
def rows(key: str, req: RowsRequest):
    """PTDF des groupes demandés et PTDF moyenne de tous les groupes connectés, sur les lignes du snapshot."""
    lo = network(key)
    with Variant(lo, req.edits) as v:
        conn = v.connected_gens()
        cs = set(conn)
        asked = [g for g in req.gens if g in cs]
        zone = ps.create_zone_from_injections_and_shift_keys("__ALL__", conn, [1.0] * len(conn))
        a = ps.create_dc_analysis()
        a.set_zones([zone])
        a.add_branch_flow_factor_matrix(lo.monitored, asked + ["__ALL__"], "m")
        m = a.run(lo.net, parameters=PARAMS).get_branch_flows_sensitivity_matrix("m")
        m = m.loc[asked + ["__ALL__"], lo.monitored].to_numpy()
        return {"lines": len(lo.monitored), "scale": SCALE, "gens": asked, "rows": b64(m[:-1]),
                "mean": [round(float(x), 6) for x in np.nan_to_num(m[-1])], "n_conn": len(conn),
                "connected": conn, "failed": v.failed}


@app.post("/api/{key}/col")
def col(key: str, req: ColRequest):
    """PTDF de tous les groupes connectés sur une ligne, et PTDF moyenne."""
    lo = network(key)
    if req.line not in set(lo.monitored):
        raise HTTPException(404, "ligne inconnue ou ouverte dans le snapshot")
    with Variant(lo, req.edits) as v:
        conn = v.connected_gens()
        zone = ps.create_zone_from_injections_and_shift_keys("__ALL__", conn, [1.0] * len(conn))
        a = ps.create_dc_analysis()
        a.set_zones([zone])
        a.add_branch_flow_factor_matrix([req.line], conn + ["__ALL__"], "c")
        c = a.run(lo.net, parameters=PARAMS).get_branch_flows_sensitivity_matrix("c")
        c = np.nan_to_num(c.loc[conn + ["__ALL__"], req.line].to_numpy())
        return {"scale": SCALE, "gens": conn, "col": b64(c[:-1]), "mean": round(float(c[-1]), 6),
                "n_conn": len(conn), "failed": v.failed}


@app.post("/api/{key}/sld/{sub}")
def sld(key: str, sub: str, req: Edits):
    """Schéma unifilaire du poste, régénéré avec les modifications."""
    lo = network(key)
    if sub not in set(lo.net.get_substations().index):
        raise HTTPException(404, "poste inconnu")
    with Variant(lo, req.edits) as v, tempfile.TemporaryDirectory() as tmp:
        svg_f, meta_f = Path(tmp) / "s.svg", Path(tmp) / "s.json"
        lo.net.write_single_line_diagram_svg(sub, str(svg_f), str(meta_f))
        meta = json.loads(meta_f.read_text())
        sw = {nd["id"]: [nd["equipmentId"], KINDS[nd["componentType"]]]
              for nd in meta["nodes"] if nd.get("componentType") in KINDS and nd.get("equipmentId")}
        return {"id": sub, "svg": svg_f.read_text(), "sw": sw, "failed": v.failed}
