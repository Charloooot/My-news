# Actus locales 3D + bouton « actualiser » — design

Date : 2026-12-18 · Statut : **validé**

Date de validation : 2026-12-18.

Trois livrables :

1. **Bouton « actualiser » du fil d'actus** (petit changement).
2. **Mode LOCAL** : chercher une commune française, voir les incidents et les projets de son agglomération sur une vue 3D holographique de la ville, avec un an d'historique (projet).
3. **Carte globale (mode MAP) au même style holographique** que le mode LOCAL, en vue à plat (petit changement, dépend du style partagé du livrable 2).

---

## 1. Bouton « actualiser » le fil d'actus

**Pourquoi.** Aujourd'hui le fil WIRE se recharge tout seul toutes les 10 min, et le rechargement manuel (`forceReloadNews`, `index.html`) n'est accessible qu'en cliquant le badge d'état, ce que personne ne devine.

**Ce qu'on fait.**
- Un bouton visible `⟳ ACTUALISER` dans l'en-tête du fil WIRE, à côté du badge d'état. Il appelle `forceReloadNews()`.
- À côté : « collecte il y a X min », d'après le champ `generated` renvoyé par `/news`. Le serveur ne collecte que toutes les 15 min (cron) : le bouton ramène la dernière collecte, pas plus frais. Le texte le rend visible.
- Pendant le chargement, le bouton tourne et reste désactivé. La protection existante de 30 s entre deux essais reste en place.

**Hors champ.** Déclencher une collecte serveur à la demande (trop lourd pour le plan gratuit : GDELT impose 6 s entre requêtes).

---

## 2. Mode LOCAL

### Intention

Comprendre **comment évoluent les communes** : ce qui s'y passe de négatif (incidents) et ce qui s'y construit (projets, entreprises qui s'installent), sur un an, pour n'importe quelle commune de France. Le tout dans le style holographique du site, sur une vraie vue 3D de la ville.

### Objectifs

- Chercher n'importe quelle commune française (Balma, Toulouse, un village…).
- Afficher son **agglomération** (intercommunalité) : chercher Balma, Toulouse ou L'Union mène au même ensemble, Toulouse Métropole, avec la commune cherchée mise en avant.
- Deux catégories seulement :
  - **Incidents** : incendies, accidents, agressions, cambriolages, interpellations, pollutions, inondations, effondrements…
  - **Projets & économie** : entreprises qui s'installent ou s'agrandissent, chantiers, urbanisme, équipements (école, métro, hôpital, zone d'activités), et aussi le négatif économique (fermetures, plans sociaux, liquidations).
- **Vue initiale = les 30 derniers jours.** C'est ce qui s'affiche à chaque recherche : carte, signaux, fiches et liste ne comptent que ces 30 jours.
- **Anciennes news consultables** : un an d'historique, collecté en arrière-plan après la première recherche puis enrichi à chaque nouvelle recherche, ouvert à la demande depuis la frise (« HISTORIQUE »).
- Placer chaque article **au plus près** : adresse → rue → quartier → commune.
- Vue 3D holographique : vrais bâtiments OpenStreetMap, signaux aux adresses, fiches HUD au-dessus des communes, frise des 12 mois.

### Non-objectifs

- Hors de France (plus tard peut-être).
- Concerts, festivals, sport, agendas, horaires de prière, pages de résultats électoraux, annonces immobilières.
- Temps réel ou notifications.
- Rendu photoréaliste façon F4Map (textures, arbres, toits détaillés).

### Anti-objectifs (échec même si « ça marche »)

- Charger quoi que ce soit de local **au lancement du site**. Tout part d'une recherche.
- **Inventer une position** : un article n'est placé à une adresse que si le texte la cite. Sinon il reste sur sa commune.
- Laisser passer le bruit (concerts, prière, élections, immobilier) : le mode doit raconter l'évolution, pas l'agenda.
- Ralentir les autres onglets : MapLibre et les données locales ne se chargent qu'à l'ouverture du mode LOCAL.

### Contraintes

- **Plan gratuit Cloudflare Workers** : 50 sous-requêtes par appel, KV à 1 000 écritures/jour, Workers AI à 10 000 neurones/jour (déjà en partie consommés par la traduction des titres).
- **Google News RSS** : 100 résultats maximum par requête ; les liens sont codés et ne s'ouvrent pas (pas de décodage par API interne de Google, exclu).
- **Bing News RSS** : liens directs vers l'éditeur + extrait, mais seulement les dernières semaines.
- **La Dépêche** (ajout du 2026-12-18) : un flux RSS par commune dans ses dix départements.
- **actu.fr** (ajout du 2026-12-19) : environ 90 hebdos locaux. Le site refuse les robots, donc on passe par Bing (`site:actu.fr <commune>`). La commune est lue dans l'URL (`/<slug>_<insee>/`).
- **BODACC** (ajout du 2026-12-19) : annonces légales des entreprises (open data DILA, sans clé, historique complet), interrogées par code postal du territoire, avec des requêtes à part pour la commune recherchée. On garde :
  - les ouvertures de liquidation, de redressement ou de sauvegarde ;
  - les rachats de fonds de commerce ;
  - les créations de sociétés et de commerces ayant un nom.

  On écarte les auto-entrepreneurs sans enseigne, les SCI et les dépôts de comptes. Une commune garde au plus 12 annonces par mois. L'adresse de l'établissement est géocodée par la BAN. C'est la source qui fait vivre les petites communes.
- **Données publiques de l'État, gratuites et sans clé** : `geo.api.gouv.fr` (communes, intercommunalités, contours) et `api-adresse.data.gouv.fr` (Base Adresse Nationale, géocodage, y compris par lot en CSV).
- **Carte** : MapLibre 4.7.1, déjà chargé à la demande par l'onglet CAMERAS (`loadMapLibre()` dans `index.html`), et tuiles OpenFreeMap sans clé. Attribution OpenFreeMap / OpenMapTiles / OpenStreetMap obligatoire.
- Le site est une seule page `index.html` (GitHub Pages) + le Worker `worker.js` ; il doit rester utilisable sur téléphone.

---

## Approches considérées

### Rendu 3D de la ville

| Option | Verdict |
|---|---|
| **F4Map** | Écarté : pas d'API, CGU interdisant toute réutilisation sans autorisation, impossible d'y poser nos signaux ou notre style. |
| **Streets GL** (clone open source de F4Map) | Écarté : abandonné, données figées en 2023, moteur complet à reprendre. |
| **OSM2World** | Écarté pour l'instant : carte web limitée à DE/AT/CH ; pour la France il faudrait générer les modèles nous-mêmes. Pourra servir plus tard pour des toits détaillés. |
| **OSM Buildings** | Écarté : plus maintenu, service de données non libre. |
| **MapLibre + OpenFreeMap** ✅ | **Choisi** (validé sur prototype) : libre, maintenu, toute la France, style holographique possible, contrôle total de la caméra et des signaux. Limite acceptée : toits plats, pas d'arbres. |

### Regroupement des communes

Options : commune seule / agglomération entière / commune d'abord puis voisines. **Choisi : agglomération** (intercommunalité officielle), commune cherchée en avant.

### Profondeur d'historique

Options : récent seulement / historique qui se construit / un an tout de suite puis ça se construit. **Choisi : un an tout de suite, puis ça se construit**, avec une vue initiale limitée aux 30 derniers jours ; l'année se consulte depuis la frise.

### Précision des positions dans l'historique

Options : A. l'historique reste placé à la commune ou à la rue citée dans le titre, l'adresse exacte seulement pour le récent ; B. retrouver chaque article ancien chez l'éditeur (recherche web par titre) pour le lire. **Choisi : A.** La vue initiale (30 jours) est justement la période où les articles se lisent en entier (liens directs Bing), donc la plus précise ; les mois anciens, consultés en archives, peuvent rester à la commune. B pourra s'ajouter plus tard si l'historique paraît trop flou.

### Disposition de la vue

Maquettes A (ville + liste), B (plan tactique + tableau), C (3D + fiches flottantes). **Choisi : C**, validé sur le prototype MapLibre.

### Sources d'articles (choix de l'implémenteur, à relire)

| Option | Verdict |
|---|---|
| Google News seul | Historique sur un an, mais titres seulement : positions au mieux à la rue citée dans le titre. |
| Flux RSS des journaux locaux | Pas d'historique, et il faudrait une liste de journaux pour chaque ville de France. |
| **Google News (historique) + Bing News (récent)** ✅ | Google News donne l'année (titres, dates, sources) ; Bing donne pour les dernières semaines des liens directs qu'on peut lire en entier pour trouver l'adresse. |

### Classement incidents / projets / bruit (choix de l'implémenteur)

| Option | Verdict |
|---|---|
| IA pour tout | Trop coûteux pour un an d'une métropole (des milliers de titres) avec 10 000 neurones/jour. |
| Mots-clés seuls | Gratuit, mais rate les titres ambigus. |
| **Mots-clés d'abord, IA pour les ambigus** ✅ | Les règles tranchent l'essentiel gratuitement ; les titres sans verdict partent par lots à l'IA tant que le budget du jour le permet, sinon ils attendent la recherche suivante. |

---

## Comment ça marche

### Parcours

1. Nouvel onglet **`11 LOCAL`** dans la barre d'onglets. À l'ouverture : un champ de recherche « Commune… » et rien d'autre ne se charge.
2. L'utilisateur tape une commune : suggestions par `geo.api.gouv.fr/communes?nom=…&boost=population` (appel direct depuis la page, CORS ouvert).
3. Choix d'une commune → MapLibre se charge (une seule fois), la caméra survole l'agglomération puis plonge sur la commune cherchée (comme le prototype).
4. Le Worker renvoie tout de suite ce qu'il a déjà en mémoire pour cette agglomération. **Priorité aux 30 derniers jours** (et aux 30 jours d'avant, pour les tendances) : la vue initiale s'affiche dès qu'ils sont là.
5. Ensuite, **en arrière-plan et sans bloquer**, la page demande un par un les mois manquants de l'année ; la frise se remplit discrètement (« historique : 7/12 mois »). Rien de cet historique ne s'affiche sur la carte tant qu'on ne l'ouvre pas.
6. Clic sur un signal : la caméra vole à l'adresse et l'article s'ouvre dans le panneau. Clic sur une fiche commune : liste de ses articles (30 jours, ou la période d'archives ouverte).
7. **Consulter les anciennes news** : dans la frise, le bouton `HISTORIQUE` (ou un clic sur un mois) bascule la carte, les fiches et la liste sur la période choisie. Bouton `30 DERNIERS JOURS` pour revenir à la vue initiale.

### Territoire affiché

- Agglomération = l'intercommunalité de la commune (`codeEpci` de `geo.api.gouv.fr`).
- Si l'intercommunalité compte **plus de 40 communes** (Grand Paris, Lyon, Aix-Marseille…), on garde la commune cherchée + les communes de l'intercommunalité dont le centre est à moins de 10 km. Les autres restent dessinées en contour discret, sans articles. *(Choix de l'implémenteur.)*
- Communes isolées (sans intercommunalité) : la commune seule.

### Collecte (Worker)

Nouveaux points d'entrée, tous en lecture (GET) et limités à des codes INSEE / EPCI valides pour ne pas devenir un proxy ouvert :

*(Les deux points d'entrée prennent le code INSEE de la commune cherchée : le Worker en déduit le territoire, puisque la règle des grandes intercommunalités dépend de la commune.)*

- `GET /local?commune=XXXXX` → l'état stocké du territoire : communes, articles, mois déjà collectés, date de dernière mise à jour. Si la dernière mise à jour a plus de 3 h, il récupère d'abord le récent (Google News 2 derniers jours + Bing News) et enrichit jusqu'à 8 articles récents non localisés en les lisant (même méthode que `/extract`).
- `GET /local/fill?commune=XXXXX&month=YYYY-MM` → collecte un mois d'historique, classe, localise, fusionne, enregistre, renvoie les nouveaux articles.

Requêtes Google News : noms des communes regroupés par lots en `OR` (`"Balma" OR "L'Union" OR …`) avec `after:`/`before:` sur le mois. Si une requête renvoie le maximum (100), on coupe la période en deux et on recommence (cas de Toulouse). Le tout reste sous 50 sous-requêtes par appel ; sinon le mois est marqué « partiel » et la page relance.

### Classement

1. **Bruit écarté** par règles : concert, festival, spectacle, match, score, championnat, horaires de prière, résultats de l'élection, annonces immobilières, agenda, sortir…
2. **Incident** si le titre (ou l'extrait) contient : incendie, feu, accident, collision, agression, cambriolage, vol, interpellé, garde à vue, mort, blessé, rixe, fusillade, noyade, pollution, inondation, effondrement…
3. **Projet & économie** si : projet, chantier, travaux, construction, ouverture, inauguration, s'installe, implantation, emplois, recrute, zone d'activités, ZAC, usine, extension, permis de construire, fermeture, plan social, liquidation, licenciements…
4. Sinon : lot envoyé à l'IA (`@cf/meta/llama-3.1-8b-instruct` ou équivalent peu coûteux) qui répond `incident` / `projet` / `autre`. Si le budget du jour est épuisé, l'article reste « à classer », masqué, et sera retenté plus tard.

Chaque article garde aussi une sous-catégorie courte (INCENDIE, ACCIDENT, +40 EMPLOIS…) pour l'étiquette du signal.

### Localisation

Par ordre de précision, sans jamais inventer :

1. **Adresse** (« 10 rue de… ») ou **rue** (« route de Lavaur ») trouvée dans le titre, l'extrait ou le texte lu, par expression régulière (rue, avenue, boulevard, place, allée, chemin, route, impasse, quai, cours, esplanade, rond-point, square…).
2. **Quartier** : noms des quartiers de l'agglomération tirés d'OpenStreetMap (une requête Overpass par agglomération, mise en cache).
3. **Commune** : nom d'une des communes de l'agglomération présent dans le texte ; sinon la commune visée par la requête.

Géocodage par la Base Adresse Nationale, **limité à la commune** concernée (`citycode`), en lot (endpoint CSV) ; résultat gardé seulement si le score est ≥ 0,6. Les positions sont stockées avec leur niveau de précision (`address`, `street`, `quartier`, `commune`).

### Stockage

- KV, une clé par territoire : `local:<epci>` (ou `local:<epci>-<insee>` pour une grande intercommunalité réduite à 10 km), contenant :
  - `communes` : `[{ code, nom, centre:[lon,lat], population }]`
  - `months` : `{ '2026-01': 'done' | 'partial' }`
  - `updated` : date ISO
  - `articles` : `[{ id, title, url, src, via:'gnews'|'bing'|'depeche'|'bodacc', date:'YYYY-MM-DD', kind:'inc'|'pro', sub:'INCENDIE', commune:'31044', place:{ level:'address'|'street'|'quartier'|'commune', label, ll:[lon,lat] } }]`
- `id` = empreinte du titre normalisé + source (déduplique Google et Bing).
- Articles de plus de 13 mois purgés à chaque écriture. Contours des communes **non stockés** : la page les demande directement à `geo.api.gouv.fr`.
- Écritures KV : une par appel `/local/fill` et une par rafraîchissement, largement sous 1 000/jour pour un usage personnel.

### Affichage (validé sur prototype)

- **Fond MapLibre** au style holographique du prototype : fond `--ink`, routes en néon cyan atténuées en vue d'ensemble, eau bleu nuit, bâtiments OpenFreeMap en volumes bleu-cyan translucides avec contour au sol, lignes de balayage et vignettage.
- **Communes** : contours officiels en pointillés lumineux ; la commune cherchée plus épaisse et éclairée.
- **Signaux** :
  - incident = anneau rouge pulsant + trait vertical ;
  - projet = faisceau vert ;
  - précision `commune` ou `quartier` = petit halo au centre de la zone plutôt qu'une épingle ;
  - étiquette courte au-dessus.
- **Fiches HUD flottantes** au-dessus de la commune cherchée et des 5 communes les plus actives : nombre d'incidents et de projets sur la période affichée, flèche de tendance. En vue initiale, la tendance compare les 30 derniers jours aux 30 jours précédents ; en archives, le mois (ou la période) choisi à celui d'avant. ▲/▼ si la variation atteint 20 % et au moins 2 articles d'écart, sinon =. *(Seuils : choix de l'implémenteur.)*
- **Panneau droit** : liste des articles de la commune sélectionnée (étiquette INCIDENT/PROJET, titre, source, date), clic = la caméra vole à l'article, lien vers l'éditeur (pour Google News, le lien Google ouvre l'article dans le navigateur).
- **Frise** en bas, deux états :
  - *vue initiale* : la frise montre les 30 derniers jours (barres par jour ou par semaine), avec à gauche le bouton `HISTORIQUE`.
  - *archives* : la frise passe aux 12 mois (barres rouges/vertes) ; clic sur un mois = la carte, les fiches et la liste montrent ce mois ; bouton `30 DERNIERS JOURS` pour revenir. Les mois encore en collecte sont en pointillés.
- En archives, un bandeau discret rappelle la période affichée (« ARCHIVES · MARS 2026 ») et que les positions anciennes sont souvent au niveau de la commune.
- Boutons : commune · rue · agglomération, rotation lente.
- **Téléphone** : le panneau devient une feuille en bas (motif existant `--sheet-h`), fiches HUD réduites à la commune cherchée.

### Ce qui est laissé à l'implémenteur

- Le découpage exact des lots `OR` et des sous-périodes, tant qu'on reste sous les limites du plan gratuit.
- Les listes de mots-clés (à affiner sur de vrais résultats Balma / Toulouse / un village).
- Le choix du modèle Workers AI le moins coûteux qui classe correctement.
- Les détails visuels fins (épaisseurs, animations), dans l'esprit du prototype.

---

## 3. Carte globale (mode MAP) au style holographique

**Pourquoi.** Une seule identité de carte sur tout le site : la carte MAP doit avoir le même rendu que le mode LOCAL.

**Aujourd'hui.** Le mode MAP (bouton GLOBE / MAP) est une carte Leaflet (`initLeafletMap()` dans `index.html`). Son fond est une carte MapLibre au style OpenFreeMap « dark » standard, insérée par la passerelle `maplibre-gl-leaflet` (`useVectorBasemap()`), avec la tuile raster Esri en secours. Cinq calques Leaflet sont dessinés par-dessus (`buildLayerNews`, `buildLayerConflicts`, `buildLayerMarkets`, `buildLayerOutbreaks`, `buildLayerQuakes`).

**Ce qu'on fait.**
- Le style holographique du mode LOCAL devient une **fonction partagée** (par ex. `holoMapStyle()`) qui renvoie l'objet de style MapLibre : fond `--ink`, eau bleu nuit, parcs sombres, routes néon cyan atténuées selon le zoom, contours et volumes des bâtiments à partir du zoom 13.
- `useVectorBasemap()` passe `style: holoMapStyle()` à la passerelle au lieu de `styles/dark`. Le mode LOCAL utilise la même fonction.
- Les cinq calques Leaflet ne changent pas ; le secours Esri reste en place.

**Approches considérées.** A. même style, vue à plat (Leaflet garde la main) ; B. remplacer Leaflet par MapLibre natif pour une vraie caméra 3D (réécriture des cinq calques). **Choisi : A** (petit chantier, sans risque pour les autres onglets). B reste possible plus tard comme livrable séparé.

**Limite acceptée.** Leaflet ne sait pas incliner la caméra : en zoomant sur une ville, les bâtiments se voient de dessus (empreintes lumineuses), pas en relief.

**Hors champ.** La carte de l'onglet CAMERAS garde son style actuel (non demandé).

**Contrôle.** Les cinq calques restent lisibles sur le nouveau fond (contraste des points de couleur sur le cyan), sur ordinateur et téléphone.

---

### Prototype de référence

`.superpowers/brainstorm/46662-1797600257/content/proto-maplibre.html` (jetable : articles fictifs, adresses réelles). Il fixe le style de la carte, des signaux, des fiches et de la frise.
