# Jean Louis David · Studio de contenus

Administration : https://backend-jld.vercel.app/ · Site public : https://www.jeanlouisdavid.com.mx/

Ce dépôt remplace intégralement l'ancien CRM de salon par un Studio visuel sur le modèle de Nathalie Studio, adapté aux contenus de Jean Louis David. L'ancien code reste récupérable dans Git au commit `83bcb524f58c358d08818c8ced92b8617ce8e9f4`. Aucune ancienne base métier n'est supprimée par ce remplacement.

Le Studio propose 12 pages en espagnol, anglais et français, l'édition directe des textes et images, les médias privés et les titres et descriptions SEO. Les modifications se sauvegardent en brouillon dans Directus. « Actualizar vista previa » actualise exclusivement l'aperçu du site sur sa branche `dev`, puis vérifie son empreinte de contenu. La livraison du site public reste dans le dépôt `o7digital/jeanlouisdavid` ; ce dépôt ne publie pas la vitrine.

Promociones gère visuels, prix, conditions, dates et instantanés publiés. Newsletter reprend le fonctionnement Suites Mine : campagnes, éditeur riche, préencabezado, CTA, aperçu, version web, export HTML, abonnés, consentement, CSV et désinscription. Pour envoyer, connecter son propre buzón Olivia One dans le Studio, sélectionner les destinataires et confirmer ; aucun e-mail n'est envoyé lors de l'installation ou des tests. Les campagnes et abonnés de Suites Mine restent dans leur espace.

Mapa mental reprend le moteur O7 du CRM : idées, sous-thèmes, connexions, dessin, cartes multiples, sauvegarde avec révisions et préparation de brouillons éditoriaux. Les cartes JLD sont privées dans son Directus ; la copie et l'export Markdown permettent de poursuivre dans les éditeurs de newsletter et promotions.

## Hébergement et données

- Vercel : projet `backend-jld`, ID `prj_ckBA5IDTY4JwEHy9otwkojzaOpXo`, équipe `olivier-steineur`. Toutes les routes sont relayées au serveur Studio Railway avec leurs cookies et méthodes HTTP. Aucun secret Directus n'est nécessaire dans Vercel.
- Railway : projet `jld-cms`, ID `1b32f1b3-e8cd-45fb-acd1-33916f534df2`, environnement existant `dev`, service Studio `186efc95-20c5-47b3-a0e2-5ed4135cb9d6`. Le serveur reste unique pour conserver les verrous d'écriture, les transferts de médias et les sessions chiffrées.
- Directus JLD : https://directus-dev-9845f670.up.railway.app/admin ; PostgreSQL et médias persistants existants. Connexion avec le compte Directus JLD du propriétaire. Remise privée existante : `~/.local/share/jld-studio/access.json` (jamais dans Git).

Les collections `site_pages`, `studio_promotions`, `public_promotions`, `studio_newsletters`, `newsletter_publications`, `newsletter_subscribers`, `newsletter_dispatch` et `studio_editorial` conservent leurs données. Les accès techniques restent sur Railway ; aucune identité Nathalie ou Suites Mine n'est utilisée. Les sessions sont HttpOnly et Secure ; les écritures exigent une origine exacte autorisée et les droits du compte connecté.

Dans l’éditeur visuel, le vert repère les contenus courants et le bleu les photos et les vidéos. Les vidéos YouTube existantes peuvent être remplacées par leur lien, par exemple dans la collection Plurality. Le rouge repère le titre et la description destinés aux moteurs de recherche ; les titres visibles restent verts. Le mot de passe distinct débloque le rouge pendant quinze minutes pour les comptes autorisés dans `STUDIO_SEO_USER_IDS`. Le verrouillage manuel conserve les brouillons, et la publication ou l’abandon d’un brouillon vert ou bleu ne touche pas au brouillon SEO quand il est verrouillé.

Railway conserve seulement l’empreinte `STUDIO_SEO_PASSWORD_HASH`. Le propriétaire récupère la clé dans `~/.local/share/jld-studio/seo-superadmin-access.txt`. Les comptes éditeurs ont uniquement la lecture Directus de `site_pages` : le serveur passe les écritures vérifiées pour `STUDIO_PAGE_EDITOR_IDS` par `STUDIO_PAGE_WRITE_TOKEN`, un compte technique limité à la lecture et mise à jour de `site_pages`. Les comptes d’infrastructure Directus restent réservés à l’administration. L’ancien cookie Studio devra être renouvelé à la connexion.

`STUDIO_ORIGIN` est l'URL canonique du Studio. `STUDIO_ALLOWED_ORIGINS` contient les autres origines exactes autorisées, séparées par des virgules : l'URL Railway historique et l'alias Git `dev` Vercel. Ajouter explicitement une origine avant de l'utiliser pour une connexion ; ne pas autoriser tous les sous-domaines Vercel.

## Développement et livraison

```sh
npm ci
npm test
npm run check
npm run build
# Charger les variables privées uniquement dans son environnement local :
npm start
```

Les gabarits publics de référence et leur provenance sont versionnés dans `cms/site-snapshot/`. Ils ne contiennent ni abonnés, ni brouillons, ni jetons. Le build vérifie leurs empreintes et les clés éditables. Après un changement des gabarits du site :

```sh
npm run sync:website -- /chemin/vers/jeanlouisdavid
npm test
npm run build
```

Cette commande exige un dépôt du site propre, reconstruit ses pages et ne copie que les gabarits, CSS et polices nécessaires à l'éditeur. Les données enregistrées dans Directus ne sont jamais écrasées.

Travailler sur `dev` et pousser des commits signés que GitHub marque comme vérifiés, car Vercel bloque les autres. Railway suit `dev` pour le serveur Studio. `main` conserve l'ancienne application. Le fichier de remise d'un compte est local et l'accès est géré dans Directus ; ni les identifiants ni les changements de contenu ne nécessitent de commit.

Pour une livraison manuelle du serveur et du point d’entrée Vercel :

```sh
npm run deploy:studio
vercel link --project backend-jld --scope olivier-steineur --yes
vercel deploy --prod --scope olivier-steineur --yes
```

Le déploiement CLI Railway utilise une liste de fichiers explicite, sans `.env`, `.vercel`, métadonnées Git ou autres projets locaux. Vérifier `/health`, la connexion, les pages, les médias, la newsletter et la carte mentale sur l'URL Vercel dans Firefox. Les contrôles `cms/studio/browser-check.mjs` et `cms/studio/marketing-browser-check.mjs` utilisent `STUDIO_TEST_URL` et un module Playwright Firefox ; ils restaurent ou suppriment uniquement leurs propres fiches privées. Aucun historique Directus n'est purgé.

Sur un déploiement Railway issu de Git, `curl -sSI https://backend-jld.vercel.app/health` renvoie `X-Studio-Revision` pour vérifier le commit réellement servi.
