# Commerce JLD · dev2

Ce service du projet Railway `jld-cms` gère la boutique de l’aperçu `dev2`. Le fichier SQLite `/data/commerce.sqlite` conserve le catalogue, les stocks, les offres et les commandes sur le volume `commerce-volume`. Utiliser une seule réplique. Au démarrage le service vérifie l’environnement Railway et le montage du volume.

```sh
railway up ./commerce --path-as-root --project 1b32f1b3-e8cd-45fb-acd1-33916f534df2 --environment dev2 --service commerce --detach
```

Le panneau `/gestion/` utilise l’identifiant `olivier` et le secret `COMMERCE_ADMIN_PASSWORD`. Les requêtes depuis le site transitent par `/api/commerce` avec `COMMERCE_PROXY_KEY`. Les deux variables doivent être distinctes. Les commandes sont en MXN et bloquent le stock pendant 15 minutes ou jusqu’à leur annulation.

Importer les références du catalogue officiel après avoir vérifié les prix, les stocks et les visuels avec les salons. Chaque ligne du fichier JSON contient un `sku` unique, une `brand` (`kerastase` ou `jean-louis-david`), un `name`, un `priceCents`, un stock entier `santaFe` et `polanco`, et un booléen `active`. `variant` et `image` (URL HTTPS) sont facultatifs. Une `offer` facultative contient un `priceCents` inférieur au prix régulier, `startsAt` et `endsAt` au format ISO UTC. Réimporter un SKU met à jour la référence.

Le catalogue de démonstration `fixtures/catalogue-dev2.json` contient six références présentées par Kérastase México. Les quantités, prix et offres y sont fictifs. Les champs facultatifs `collection`, `description` et `demo` renseignent les fiches, les filtres et la mention de démonstration. Importer ce fichier dans le panneau `dev2` uniquement.

La boutique est désactivée par défaut. Activer Kérastase depuis le panneau une fois le catalogue importé. La gamme Jean Louis David dispose de sa propre commande d’activation.

Pour activer Stripe en mode test, ajouter au seul service Railway `commerce` de `dev2` la clé `COMMERCE_STRIPE_SECRET_KEY` (`sk_test_`, `rk_test_` ou `rkcs_test_`) et le secret `COMMERCE_STRIPE_WEBHOOK_SECRET` du webhook sandbox `https://commerce-dev2.up.railway.app/api/stripe/webhook` pour `checkout.session.completed` et `checkout.session.expired`. Configurer les deux variables avant de redéployer. Le bouton de paiement apparaît dans l’aperçu Vercel de la branche `dev2`. Les versions d’aperçu propres à un commit permettent de tester le catalogue et le panier. Les paiements confirmés par Stripe déduisent le stock une seule fois et les sessions expirées libèrent le stock.

En l’absence de ces identifiants de test, le panier crée uniquement des commandes sans encaissement. Une session de paiement ouverte prolonge le blocage du stock jusqu’à ce que Stripe confirme le paiement ou l’expiration.

L’agenda intégré génère les créneaux de test de Santa Fe et Polanco sur les 21 prochains jours. Le panier peut inclure un service avec un acompte fictif de 100 MXN, des produits ou les deux. La réservation du créneau et des produits est atomique. Un paiement Stripe confirmé conserve le créneau dans l’agenda de test, et une annulation ou une expiration le libère avec le stock.
