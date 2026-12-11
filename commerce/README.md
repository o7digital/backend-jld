# Commerce JLD · dev2

Ce service du projet Railway `jld-cms` gère la boutique de l’aperçu `dev2`. Le fichier SQLite `/data/commerce.sqlite` conserve le catalogue, les stocks, les offres et les commandes sur le volume `commerce-volume`. Utiliser une seule réplique. Au démarrage le service vérifie l’environnement Railway et le montage du volume.

```sh
railway up ./commerce --path-as-root --project 1b32f1b3-e8cd-45fb-acd1-33916f534df2 --environment dev2 --service commerce --detach
```

Le panneau `/gestion/` utilise l’identifiant `olivier` et le secret `COMMERCE_ADMIN_PASSWORD`. Les requêtes depuis le site transitent par `/api/commerce` avec `COMMERCE_PROXY_KEY`. Les deux variables doivent être distinctes. Les commandes sont en MXN et bloquent le stock pendant 15 minutes ou jusqu’à leur annulation.

Importer les références du catalogue officiel après avoir vérifié les prix, les stocks et les visuels avec les salons. Chaque ligne du fichier JSON contient un `sku` unique, une `brand` (`kerastase` ou `jean-louis-david`), un `name`, un `priceCents`, un stock entier `santaFe` et `polanco`, et un booléen `active`. `variant` et `image` (URL HTTPS) sont facultatifs. Une `offer` facultative contient un `priceCents` inférieur au prix régulier, `startsAt` et `endsAt` au format ISO UTC. Réimporter un SKU met à jour la référence.

La boutique est désactivée par défaut. Activer Kérastase depuis le panneau une fois le catalogue importé. La gamme Jean Louis David dispose de sa propre commande d’activation. Les commandes créées dans cet environnement sont des commandes de test sans encaissement.
