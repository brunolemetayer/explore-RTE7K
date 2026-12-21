# explore-RTE7K

Exploration du jeu de données [OpenSynth/D-GITT-RTE7000-2021](https://huggingface.co/datasets/OpenSynth/D-GITT-RTE7000-2021) : le réseau de transport électrique français (RTE, 63 à 400 kV) en topologie *node-breaker*, un instantané toutes les 5 minutes, au format IIDM.

## Démarrer

```bash
pip install -r requirements.txt
jupyter lab notebooks/01_snapshot_sur_carte.ipynb
```

Le notebook télécharge un snapshot depuis Hugging Face (dans `data/`) et les positions des postes depuis OpenStreetMap (API Overpass, mis en cache dans `data/`).

## Contenu

| | |
|---|---|
| `notebooks/01_snapshot_sur_carte.ipynb` | Structure d'un snapshot, Network Area Diagram (automatique puis géographique), carte interactive |
| `rte7k/data.py` | Liste et téléchargement des snapshots |
| `rte7k/geo.py` | Géolocalisation des postes (OSM `ref:FR:RTE` + barycentre des voisins) et extension `substationPosition` |
| `rte7k/maps.py` | Carte folium : postes, lignes par tension, production installée par filière |
| `outputs/` | NAD générés (SVG) |

## Ce qu'il faut savoir sur les données

- Pas de coordonnées dans les fichiers : il faut les reconstruire (ici via OpenStreetMap, 80 % de correspondance directe des codes postes, le reste par voisinage).
- Pas d'injections ni de flux : P, Q, V et `target_p` sont vides. Le NAD montre donc la structure, pas les transits.
- Le 400 kV est codé 380 kV ; les interconnexions sont des *dangling lines*.

## Aperçu

| NAD 400 kV, disposition automatique | NAD 400 kV, disposition géographique |
|---|---|
| ![](docs/img/nad_400kv_force.png) | ![](docs/img/nad_400kv_geo.png) |

Carte interactive (postes, lignes 225/400 kV, nucléaire) :

![](docs/img/carte.png)

*Positions des postes : © contributeurs OpenStreetMap, licence ODbL.*
