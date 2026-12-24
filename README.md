# Bunco

Run a Bunco night from your phones: live table scores, a bell when the head table hits 21, and automatic seats and partners every round.

Each table taps in its rolls. The app keeps every score, rings a bell when the head table reaches 21, and gives everyone their next table and partner. Ghost players fill empty seats.

The host's phone runs the game and saves it. Other phones connect straight to it using WebRTC. PeerJS's free public server introduces them, so everyone needs internet to load the page and join.

- `index.html`: the page
- `game.js`: the rules and scoring
- `app.js`: this game's screens
- `core.js` and `style.css`: the connections, saved games, common screens and styles shared by Astrobytes games
- `peerjs.min.js` and `qrcode.js`: MIT-licensed libraries, listed in `THIRD-PARTY.txt`

There is no build step. Host these files on any static HTTPS site, such as GitHub Pages.

© 2026 Astrobytes. All rights reserved.
