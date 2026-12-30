# Tacho-Design-Format (`.tacho.json`)

Eine Datei = ein Tacho. Laden in der App: Einstellungen → Tacho-Designs → „Design-Datei laden“ oder „Designs vom Server holen“ (Ordner `designs/` in diesem Repo). Kein neuer APK-Bau nötig.

Aufbau: `{ format:"tacho-design", v:1, name, aspect, orient, bg:{color,img}, els:[...] }`
Elemente haben `t` (Typ), `x y w h` in Prozent der Fläche, `rot`, `op`, `show` plus typabhängige Felder.
Typen: text, value, bar, arc, needle, dial, rect, image, sign, road, next.
Werte (`src`): speed, kmh, alt, dirname, total, trip, day, max, clock, u. a. (siehe `Design.SRC`).
Beispiele erzeugt `node tools/make-designs.js`. Bilder liegen als Data-URL in der Datei.


## Neu: Straßen-Vorschau und Höhenmeter

- Das Element `navi` zeigt bei laufender Route eine kleine Straßen-Vorschau (Kurven voraus). Mit `"vor": false` bleibt sie in diesem Element aus.
- Neue Werte für `src` und `cyc`: `climb` (Höhenmeter bergauf heute) und `descent` (bergab). Sie zählen, wenn der Höhenverlauf zusammen mit der Tagesstrecke aufgezeichnet wird.

### Navi-Aufbau "spur"
`{"t":"navi","lay":"spur"}`: oben große Fahrspur, darunter kleiner Pfeil mit Entfernung und Straße, unten „danach“. Braucht eine Höhe von etwa 70 % im Querformat.

### Scroll-Bereich
`{"t":"scroll","id":"s1","x":66,"y":14,"w":32,"h":83}` – Elemente mit `"sc":"s1"` liegen darin; ihr x/y/w/h sind Prozent dieses Bereichs, y darf über 100 gehen. Der Bereich muss in `els` vor seinen Elementen stehen.

### Navi-Aufbau "seite"
`{"t":"navi","lay":"seite"}`: links nächste Abbiegung mit Pfeil und darunter „danach“, rechts die Straßen-Vorschau über die volle Höhe. Vorlage: „Tacho Cockpit Groß“.

`"side": 28–65` legt die Breite der Pfeil-Spalte in Prozent fest (Standard 37); ab 46 werden Pfeile und Schrift größer.
