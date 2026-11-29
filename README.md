# Boundless Black 2 en español — Parcheador web

Página estática (HTML + JavaScript) que traduce al español una ROM de
**Pokémon Boundless Black 2** directamente en el navegador. Las ROMs no se
suben a ningún servidor.

- `index.html`: la página.
- `app.js`: la interfaz.
- `ndslib.js`: lectura/escritura de la ROM, NARC y textos de Gen 5 (port de las
  herramientas en Python del proyecto).
- `traduccion_es.json.gz`: toda la traducción (se genera con
  `herramientas/empaquetar.py` y se copia aquí).

Necesita la ROM de Boundless Black 2 en inglés (v1.0, v1.0.1 o v1.0.4) y,
opcionalmente, la de Pokémon Negro 2 en español para los gráficos con texto.

Pokémon © Nintendo / Creatures / GAME FREAK. Este proyecto no incluye ROMs.
