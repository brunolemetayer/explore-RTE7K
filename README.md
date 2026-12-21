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

## Site d'exploration (statique)

Le dossier `site/` contient un site sans serveur : carte de tous les postes et lignes (20 à 400 kV),
schéma unifilaire cliquable de chaque poste, et simulation d'influence des groupes sur les lignes
(sensibilités DC précalculées).

Construire les données puis servir le site en local :

```bash
python -m rte7k.site_build --out site 2021/04/27/recollement-auto-20210427-0100-enrichi.xiidm.bz2
python -m http.server -d site 8000   # puis http://localhost:8000
```

Compter environ 3 minutes et 120 Mo par snapshot. Les données de chaque snapshot vont dans
`site/data/<AAAAMMJJ-HHMM>/` : `base.json` (postes, lignes, groupes), `ptdf/g/*.bin` et `ptdf/l/*.bin`
(matrice PTDF groupe × ligne, découpée par groupe et par ligne, chargée à la demande),
`subs/*.json.gz` (schéma unifilaire SVG, organes de coupure et départs de chaque poste).

Déploiement : le workflow `.github/workflows/pages.yml` construit le site pour trois snapshots
(nuit d'avril, soirée d'hiver, midi d'été) et le publie sur GitHub Pages à chaque push sur `main`
touchant `site/`, `rte7k/` ou `assets/`. Il se lance aussi à la main (onglet Actions, « Run workflow »)
avec une autre liste de snapshots. Il faut d'abord activer Pages : Settings > Pages > Source :
« GitHub Actions ».

Limites : les modifications de topologie sont visuelles (les sensibilités restent celles du snapshot
d'origine), et les lignes en antenne n'ont aucune influence en DC. Sources des fichiers de `assets/` :
positions OpenStreetMap (ODbL), noms des postes ODRE (Licence Ouverte), contours Natural Earth.

## API de recalcul après reconfiguration (Railway)

`server/app.py` (FastAPI + PyPowsybl) recalcule ce que le site ne peut pas précalculer quand la
topologie est modifiée (organes de coupure, départs) : PTDF des groupes choisis et moyenne de tous les
groupes connectés (`POST /api/<snapshot>/rows`), PTDF de tous les groupes sur une ligne
(`POST /api/<snapshot>/col`), schéma unifilaire régénéré (`POST /api/<snapshot>/sld/<poste>`).
Chaque requête applique les modifications sur une variante IIDM temporaire, environ 1 s par calcul
une fois le snapshot chargé (4 s au premier appel). Les snapshots sont téléchargés depuis Hugging Face
à la demande et gardés en mémoire (2 au plus, variable `RTE7K_MAX_NETWORKS`).

En local : `pip install -r server/requirements.txt && uvicorn server.app:app --port 8000`.

Sur Railway :
1. Donner à l'app GitHub de Railway l'accès à ce dépôt, puis créer un service « Deploy from GitHub repo ».
   `railway.json` et le `Dockerfile` à la racine sont pris en compte automatiquement.
2. Prévoir au moins 2 Go de mémoire. Facultatif : `RTE7K_CORS=https://brunolemetayer.github.io`
   pour n'accepter que le site.
3. Settings > Networking > « Generate Domain », puis dans GitHub : Settings > Secrets and variables >
   Actions > onglet Variables > `RTE7K_API` = l'URL Railway (sans / final). Relancer le workflow Pages :
   le site appelle alors l'API dès que la topologie diffère du snapshot.
