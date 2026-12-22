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

Limites : sans l'API de recalcul, les modifications de topologie sont visuelles (les sensibilités
restent celles du snapshot d'origine), et les lignes en antenne n'ont aucune influence en DC. Le détail
des sources est dans [Sources de données](#sources-de-données).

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

## Sources de données

Cette section décrit précisément d'où vient chaque information affichée par le site. La même
documentation est publiée avec le site (`site/doc.html`, lien « Documentation » dans l'en-tête).
Les chiffres sont ceux du snapshot du 27/04/2021 à 01:00.

### Vue d'ensemble

| Information affichée | Source | Licence |
|---|---|---|
| Postes, niveaux de tension, lignes, transformateurs, organes de coupure, groupes | Snapshot IIDM du jeu [OpenSynth/D-GITT-RTE7000-2021](https://huggingface.co/datasets/OpenSynth/D-GITT-RTE7000-2021) (RTE) | CDLA-Permissive-2.0 |
| Position géographique des postes | [OpenStreetMap](https://www.openstreetmap.org/), clé `ref:FR:RTE`, via l'API Overpass, complétée par calcul | ODbL 1.0 |
| Nom et département des postes | ODRE, jeu [`postes-electriques-rte`](https://odre.opendatasoft.com/explore/dataset/postes-electriques-rte/) | Licence Ouverte Etalab 2.0 |
| Centre régional des postes | Propriété `regionCvg` des postes dans le snapshot IIDM | CDLA-Permissive-2.0 |
| Contours des pays | [Natural Earth](https://www.naturalearthdata.com/) 1:10m, via le paquet npm `world-atlas` (`countries-10m`) | Domaine public |
| Capacité des lignes, sensibilités (PTDF), schémas unifilaires | Calculés avec [PyPowsybl](https://github.com/powsybl/pypowsybl) 1.18 à partir du snapshot | (calcul) |

### Réseau électrique : le snapshot IIDM

- **Jeu de données** : OpenSynth/D-GITT-RTE7000-2021 sur Hugging Face, publié par RTE avec
  OpenSynth/D-GITT, licence CDLA-Permissive-2.0. Un fichier toutes les 5 minutes sur toute l'année 2021,
  nommé `2021/MM/JJ/recollement-auto-AAAAMMJJ-HHMM-enrichi.xiidm.bz2` (environ 1,5 Mo compressé,
  33 Mo de XML). Format IIDM de PowSyBl en topologie détaillée *node-breaker*, lu avec
  `pypowsybl.network.load`. La liste des snapshots vient de l'API Hugging Face (`rte7k/data.py`).
- **Ce que contient un fichier** : la structure et la topologie du réseau de transport, sans aucune
  injection ni aucun transit (P, Q, V, `target_p`, `p0` sont vides). Le 27/04/2021 01:00 :
  4 816 postes, 5 874 niveaux de tension, 7 744 lignes, 1 776 transformateurs à deux enroulements,
  85 836 organes de coupure, 6 887 consommations, 5 672 groupes, 45 *dangling lines*
  (interconnexions avec les pays voisins), aucune ligne HVDC.
- **Niveaux de tension** : tous les niveaux du fichier sont affichés, de 20 à 400 kV. La tension
  nominale `nominal_v` d'un niveau est ramenée à sa valeur usuelle : ≥ 300 kV → 400 (le 400 kV est
  codé 380 dans les fichiers), ≥ 200 → 225, ≥ 120 → 150, ≥ 80 → 90, ≥ 60 → 63, ≥ 40 → 45, sinon 20.
  La tension d'un poste est celle de son niveau le plus élevé ; celle d'une ligne est celle de son
  côté 1. Lignes affichées : 4 120 à 63 kV, 1 599 à 225 kV, 1 460 à 90 kV, 427 à 400 kV, 70 à 45 kV,
  48 à 150 kV, 20 à 20 kV.
- **Lignes** : chaque ligne IIDM (`get_lines`) est dessinée en **segment droit** entre les positions de
  ses deux postes ; le fichier ne contient aucun tracé. Les transformateurs relient deux niveaux d'un
  même poste et ne sont pas dessinés sur la carte. Une ligne est « en service » si elle est connectée
  à ses deux extrémités (`connected1` et `connected2`) ; sinon elle est affichée ouverte (738 lignes).
  Les interconnexions (*dangling lines*) n'ont pas de poste à l'étranger et ne sont pas dessinées.
- **Capacité d'une ligne** : limite thermique permanente du côté 1, dans le groupe de limites
  sélectionné (`selected_limits_group_1`), convertie en puissance :
  `capacité (MW) = √3 × U_nominale côté 1 (kV) × I_permanent (A) / 1000`. Valeur écartée si elle est
  nulle, négative ou supérieure à 6 000 MW (82 lignes sans capacité). Elle sert à exprimer les
  variations de transit en % de la capacité.
- **Topologie des postes** : le schéma unifilaire est généré par PyPowsybl
  (`write_single_line_diagram_svg`) pour chaque poste. Les organes de coupure cliquables sont les
  *switches* IIDM du poste (disjoncteurs, sectionneurs) avec leur état `open` ; les départs sont les
  lignes, transformateurs et groupes raccordés à chaque niveau de tension. Ces modifications sont
  appliquées dans une variante IIDM temporaire (`clone_variant`, `update_switches`, `connect`,
  `disconnect`) quand l'API de recalcul est utilisée.
- **Limites connues** (fiche du jeu de données) : les identifiants sont en principe stables dans le
  temps, mais peuvent changer lors de travaux ou de modifications du réseau.

### Position des postes : OpenStreetMap et calcul

Les fichiers ne contiennent aucune coordonnée. Elles sont reconstruites ainsi (`rte7k/geo.py`) :

1. **OpenStreetMap** : la requête Overpass
   `[out:json][timeout:240];nwr["ref:FR:RTE"]["power"="substation"];out center tags;`
   renvoie les postes électriques OSM qui portent le code RTE à 5 caractères dans la clé
   `ref:FR:RTE` (valeurs multiples séparées par `;` acceptées). Pour une surface (*way*, *relation*),
   la position est son centre (`out center`). Le résultat est figé dans
   `assets/osm_rte_substations.csv` (4 027 codes, extrait le 21/12/2026) : colonnes `ref`, `lat`, `lon`,
   `osm_name`, `osm_id`. © contributeurs OpenStreetMap, licence ODbL.
2. **Correspondance** : le code OSM est comparé à l'identifiant du poste IIDM, qui est le même code
   RTE. 3 870 postes sur 4 816 (80 %) sont placés ainsi.
3. **Barycentre des voisins** : les 946 autres sont placés au barycentre des postes auxquels ils sont
   reliés par une ligne ou un transformateur, en propageant de proche en proche (20 passes au plus).
   Ces positions sont approximatives ; le site les signale comme « position estimée ».
4. **Projection** : équirectangulaire centrée sur 46,5° N (longitudes multipliées par cos 46,5°),
   cadre longitude −5,6 à 10, latitude 41,2 à 51,4, 1 000 unités de large.

### Noms, départements et centres régionaux des postes

- **Nom et département** : jeu ODRE `postes-electriques-rte` (Open Data Réseaux Énergies, données RTE),
  colonnes `code_poste`, `nom_poste`, `departement`, figé dans `assets/postes_rte_odre.csv`
  (5 042 postes après dédoublonnage), Licence Ouverte. La jointure se fait sur le code poste :
  4 717 postes sur 4 816 (98 %) ont un nom ; les autres sont affichés sous leur code. ODRE ne publie
  plus de coordonnées ni de tracés de lignes, d'où le recours à OpenStreetMap.
- **Centre régional** : propriété `regionCvg` du poste dans le fichier IIDM (centre régional RTE
  dont dépend le poste, par exemple Toulouse pour Le Blayais), affichée « centre de … ».

### Fond de carte

Contours des pays de Natural Earth au 1:10m (domaine public), pris dans le paquet npm `world-atlas`
(`countries-10m.json`) et convertis avec `topojson-client`, coordonnées arrondies à 3 décimales, dans
`assets/countries.json`. Aucune tuile de carte n'est chargée.

### Groupes de production

- **Source** : les groupes (`get_generators`) du même snapshot IIDM. Champs utilisés : identifiant,
  niveau de tension (d'où le poste et sa position), `energy_source`, `max_p`, `connected`.
  Les puissances de consigne et produites (`target_p`, `p`) sont vides dans le jeu de données :
  **le site ne montre aucune production réelle**, seulement la puissance maximale.
- **Filière** : `energy_source` IIDM traduit en nucléaire (`NUCLEAR`), thermique (`THERMAL`),
  hydraulique (`HYDRO`), éolien (`WIND`), solaire (`SOLAR`), autre (`OTHER`).
- **Sélection** : seuls les groupes de `max_p` ≥ 1 MW sont gardés (3 913 sur 5 672, surtout du
  petit solaire écarté). Par filière : solaire 2 036 (801 connectés), éolien 863 (819), hydraulique 825
  (398), thermique 112 (51), nucléaire 60 (38), autre 17 (7). 2 114 groupes sont connectés.
- **Nom affiché** : nom ODRE du poste de raccordement, filière et puissance maximale, par exemple
  « BLAYAIS (LE) · nucléaire · 910 MW » ; la recherche porte aussi sur l'identifiant IIDM du groupe.
- **Sur la carte (mode « influence ligne »)** : un rond par poste, coloré selon l'influence du groupe le
  plus influent du poste. Deux tailles au choix :
  - *Influence × Pmax* (par défaut) : surface proportionnelle à `|Σ influence × max_p|` des groupes du
    poste, c'est-à-dire les MW induits sur la ligne si ces groupes variaient de toute leur puissance
    maximale ; le poste le plus impactant de la ligne a 18 px de rayon. Le tableau est trié sur cette
    valeur, et les groupes sous 1 % de la plus forte ne sont pas dessinés.
  - *Pmax seule* : surface proportionnelle à la `max_p` cumulée (échelle fixe, 5 500 MW = 18 px de
    rayon) ; tableau trié sur l'influence, groupes sous 2 % de la plus forte influence non dessinés.
- **Ce que la source ne dit pas** : ni le propriétaire, ni le nom commercial de la centrale, ni la
  production à l'instant du snapshot. L'état connecté ou déconnecté est celui du fichier.

### Sensibilités des groupes sur les lignes (PTDF)

- **Préparation** : le snapshot ne contient pas d'injections. `rte7k/sensitivity.py` (`fill_ssh`) met
  toutes les injections à zéro (groupes, consommations, batteries), coupe les régulations, puis
  abaisse le niveau de validation à `STEADY_STATE_HYPOTHESIS`. En courant continu, les sensibilités ne
  dépendent pas des injections, seulement de la topologie et des réactances.
- **Calcul** : analyse de sensibilité DC de PyPowsybl (`create_dc_analysis`,
  `add_branch_flow_factor_matrix`) avec un nœud bilan unique (`distributed_slack=False`). Le PTDF d'un
  groupe sur une ligne est la variation du transit de la ligne (MW) pour +1 MW injecté par le groupe
  et retiré au nœud bilan. Tout transfert équilibré (somme des variations nulle) est indépendant du
  choix du nœud bilan.
- **Stockage** : PTDF arrondi à 10⁻⁴ et stocké en entiers 16 bits (× 10 000), un fichier par groupe
  (`ptdf/g/<i>.bin`) et un par ligne en service (`ptdf/l/<j>.bin`).
- **Groupes déconnectés** : pour pouvoir les reconnecter dans la simulation, un groupe déconnecté
  reprend le PTDF du groupe connecté de plus forte `max_p` du même niveau de tension, sinon celui du
  premier jeu de barres connecté de ce niveau (même point d'injection en DC). Sans l'un ni l'autre,
  il n'est pas simulable (21 groupes).
- **Compensation** : variations des groupes principaux `ΔP_i`, compensation `−ΣΔP_i` répartie selon
  les poids choisis ; par défaut, uniformément sur tous les autres groupes connectés :
  `PTDF_comp = (Σ PTDF de tous les groupes connectés − Σ PTDF des principaux) / (N − n_principaux)`.
  Influence d'un groupe sur une ligne (mode ligne) : `v_g = PTDF_g − (Σ PTDF − PTDF_g) / (N − 1)`,
  soit l'effet de +1 MW sur ce groupe compensé uniformément par tous les autres.
- **Après reconfiguration** : quand la topologie diffère du snapshot (organes de coupure, départs),
  le site demande les PTDF à l'API (`server/app.py`), qui applique les modifications dans une variante
  IIDM, refait le même calcul et renvoie la moyenne des PTDF de tous les groupes connectés via une zone
  PyPowsybl (`create_zone_from_injections_and_shift_keys`).
- **Limites** : environ 2 200 lignes en antenne ont un PTDF nul pour tous les groupes (normal en DC) ;
  l'approximation DC ignore les pertes, la tension et la puissance réactive ; les groupes reconnectés
  utilisent le PTDF d'un voisin électrique.
