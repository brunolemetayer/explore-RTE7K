"""Téléchargement des snapshots xiidm.bz2 depuis Hugging Face."""
from __future__ import annotations

import json
import random
import urllib.request
from pathlib import Path

DATASET = "OpenSynth/D-GITT-RTE7000-2021"
BASE = "https://huggingface.co"


def list_snapshots(dataset: str = DATASET) -> list[str]:
    """Liste des fichiers .xiidm.bz2 du dépôt (l'API plafonne la liste à ~50 000 fichiers)."""
    with urllib.request.urlopen(f"{BASE}/api/datasets/{dataset}") as r:
        info = json.load(r)
    return sorted(s["rfilename"] for s in info["siblings"] if s["rfilename"].endswith(".xiidm.bz2"))


def download_snapshot(path: str | None = None, dest: str | Path = "data", dataset: str = DATASET,
                      seed: int | None = None) -> Path:
    """Télécharge un snapshot (au hasard si ``path`` est None) et renvoie son chemin local."""
    if path is None:
        path = random.Random(seed).choice(list_snapshots(dataset))
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    out = dest / Path(path).name
    if not out.exists():
        urllib.request.urlretrieve(f"{BASE}/datasets/{dataset}/resolve/main/{path}", out)
    return out
