# Sobremesa

Juego de cartas de conversación multijugador. Una persona crea una sala, las demás escanean un QR con el celular y todos ven la misma carta. Las preguntas se responden por turnos y en voz alta.

- 120 preguntas originales en 6 categorías: Raíces, Aprender, Vínculos, Sueños, Ahora y Curiosidad (`questions.js`).
- Salas con código de 4 caracteres y QR. No hace falta instalar nada ni crear cuentas.
- Turnos automáticos, "paso" (sacar otra carta), saltar el turno de alguien que se desconectó, reconexión con el mismo lugar.
- Modo "pantalla de mesa" para una TV o computadora que muestra las cartas en grande y no juega.
- Favoritas guardadas en cada dispositivo.
- Guía de inicio de 5 pantallas: aparece sola la primera vez y se puede volver a abrir con "¿Cómo se juega?".
- Animación de bienvenida al abrir, y portada que pregunta "¿Crear una sala o unirme a una?".
- Turno siempre visible ("¡Te toca!" / "Le toca a Ana"), botones que dicen su efecto y deslizar la carta a la izquierda para pasar.
- En el celular cada pantalla cabe completa, sin scroll.

## Correr localmente

```bash
npm install
npm start          # http://localhost:3000
npm run smoke      # prueba de humo con 3 clientes simulados
```

## Desplegar en Easypanel

1. En el proyecto, crea un servicio **App**.
2. **Source:** GitHub, repositorio `samueltg92/sobremesa`, rama `main`.
3. **Build:** Dockerfile (el que está en la raíz).
4. **Domains:** agrega tu dominio o el subdominio que te da Easypanel, apuntando al **puerto 3000**, con HTTPS.
5. Deploy.

Variables opcionales:

| Variable | Para qué |
|---|---|
| `PUBLIC_URL` | URL pública para los QR (por ejemplo `https://sobremesa.midominio.com`). Si falta, se toma del dominio de la petición. |
| `ROOM_TTL_HOURS` | Horas que vive una sala (por defecto 6). Las salas vacías se borran a los 30 minutos. |

Las salas viven en memoria: deja **una sola réplica**, y ten en cuenta que un redeploy cierra las salas abiertas.

## Música

"Florist", de TAD, de la [Lofi Compilation](https://opengameart.org/content/lofi-compilation) en OpenGameArt, con licencia CC0 (dominio público). Se recodificó a 128 kbps con fundidos cortos para el bucle (`public/music/florist.mp3`).

## Licencia

MIT. Las preguntas también se pueden reutilizar libremente.
