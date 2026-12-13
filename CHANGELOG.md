# Changelog

## 2.4.0

- `ingestion.derived` : layers calculées par le convertisseur (`@spotsguru/om-file-ingestion` ≥ 0.2.0, crate `om-derived`) et écrites dans chaque échéance où leurs dépendances existent, avant les sha256 et la publication. Transmises au convertisseur, acceptées dans sa sortie en plus de `variables`, listées dans `meta.json`, prises en compte dans la signature du run (seulement si non vide : un run sans layer garde sa signature).
- `resources.outputBytesPerValue` (]0, 8], défaut 8) : octets par valeur de l'estimation de sortie vérifiée avant téléchargement et conversion. À 8, AROME France 0,025° (771 variables, 52 échéances) exigeait ~257 Go libres pour ~11 Go réels (~0,33 octet par valeur mesuré le 13/12/2026).
- Moteur renommé `grib-ingestion` (empreinte du binaire, dossier de travail par défaut `.grib-ingestion`).

## 2.3.0

- AROME outre-mer en table (`OVERSEAS`, `lib/sources/meteofrance.js`) : océan Indien, Nouvelle-Calédonie (`arome_new_caledonia`, `NCALED`, 521 × 491) et Polynésie (`arome_polynesia`, `POLYN`, 521 × 507). Même famille `arome-om`, grille 0,025°, horaire jusqu'à +48 h, run toutes les 6 h ; HP3 et IP4 absents à +0 sur toutes les zones. Grilles relevées dans les GRIB du run 2026-11-22 00Z.

## 2.2.0

- Historique glissant : repli par échéance. Quand le fichier retenu (run le plus récent) n'a pas toutes les variables d'un run antérieur pour la même échéance — fichier d'initialisation sans cumuls, run intermédiaire qui publie moins de champs (IFS 06/18Z) —, ce fichier antérieur est gardé sur disque et exposé par `orch.getFallbackPath(model, key)` / `ForecastHistory.fallback(key)`. Le validateur peut renvoyer la liste des variables du fichier (`string[]`) au lieu d'un booléen ; un booléen garde l'ancien comportement (aucun repli).

## 2.1.0 — préparation locale, non publiée

- Catalogue unique fourni par l’application : suppression des modèles embarqués, des modèles du pilote et des filtres d’activation implicites ; chargement partagé serveur/worker/CLI.

- Acquisition GRIB Météo-France intégrée à l'orchestrateur existant ; convertisseur indépendant injecté.
- Sélection explicite de variables, file bornée, reprises sur cache vérifié et contrôle des ressources.
- Publication de runs OM spatiaux, reprise d'indexation et rétention GRIB indépendante.
- Gestion de l'historique des prévisions déplacée depuis le serveur, avec politique conservée.
- API d'observation, métriques Prometheus, inspection de configuration hors ligne et worker isolé.
- Préparation AROME océan Indien : 11 paquets, +0 à +48 h et 30 variables ; modèle désactivé.
- Plafond de taille GRIB configurable par source sans modifier les téléchargements OM historiques.
- 49 tests ingestion/historique et régressions historiques hors ligne vérifiés.

Cette version n'est ni taguée, ni poussée, ni publiée. Le tag existant v2.0.2 reste inchangé. Les tests du codec natif et la compilation TypeScript/Rust restent à effectuer.


## 2.0.2

### Fixed

- A file is never downloaded twice at the same time. `processValidTime` only checks the
  final file on disk, while the status check runs every minute and a large file takes
  several minutes to arrive: every tick re-queued the files still in flight, both
  downloads wrote the same `.tmp`, and the second one failed at rename (ENOENT) after
  using the full bandwidth — about 13 % of all downloads in production. Queued and
  in-flight files are now tracked (`inFlight`) and skipped by `processValidTime` and
  `downloadWithPriority`, which share the new `enqueueDownload`. Covered by
  `test/verify-inflight-dedup.js`.

## 2.0.1

### Fixed

- `dropKeyForFile` compares resolved paths instead of raw strings. The orchestrator indexes
  `path.join(cacheDir, …)` while an external ingestion (a `managed: false` model) may index
  an absolute path; with a relative `cacheDir` the two forms never matched, so cleanup
  deleted the file and kept the key, which then pointed at a missing file until the next
  index rebuild. The guard itself is unchanged: a key repointed at another file (a newer
  run) is still preserved. Covered by `test/verify-drop-key-path-forms.js`.


## 2.0.0

### Breaking

- **`retentionHours` is now honoured.** Until 1.2.0 the value declared per model was
  ignored and cleanup always used 24 h. Existing configurations therefore delete files
  more aggressively after this upgrade — a model declaring `retentionHours: 2` keeps two
  hours of files instead of twenty-four. **Review your values before upgrading.**
  Two clocks are involved, unchanged in nature but now driven by your value: files are
  dropped on their mtime (download/write time), LMDB keys on the forecast step they name.
  With a short retention, the index can therefore outlive the files it points at.

### Added

- **`managed: false`** on a model: it is indexed, rebuilt at startup and cleaned up like
  any other, but never downloaded. For models fed by an external ingestion that drops
  files into `cacheDir/<model>/`. `baseUrl`/`statusFile` are unused for those.
  The guard sits in `checkAndDownloadModel` and `downloadWithPriority`, so no caller can
  bypass it.

### Fixed

- Cleanup no longer throttles deletions to 10 files/second, which turned a large purge
  into tens of minutes; only parallelism is bounded now.
- LMDB key removal and index rebuild write in a single transaction instead of one commit
  per key (~1000x on large caches), and the index rebuild skips models with no open
  database instead of walking their directories for nothing.
- `test/test-scenarios.js` no longer reports a false failure for the priority scenario
  (the function was imported but called as a method).
